"""Local video catalogue ingestion and operation lifecycle (ADR-0059). No access to original files."""

from __future__ import annotations

import hmac
import json
import math
import re
from datetime import datetime
from typing import Any

from fastapi import HTTPException, Request
from opagent_core.ids import uuid7
from opagent_core.video import FORMATS, MAX_SAMPLES, PAGE_SIZE, PREVIEW_ISSUES, VISUAL_ISSUES, creation_time
from opagent_db.schema import operation, source, video, video_frame, worker, worker_task
from sqlalchemy import func, insert, or_, select, text, update
from sqlalchemy.dialects.postgresql import insert as pg_insert

from . import approvals, preflight, routes_public
from .operations import ensure_operation, set_op_status
from .state import DEFAULT_WS, AppState

ACTIVE = ("queued", "waiting", "running", "pausing", "paused", "cancelling", "interrupted")
HASH = re.compile("[0-9a-f]{64}")
LOOPBACK = ("127.0.0.1", "::1", "localhost", "testclient")


def local_ui(req: Request, *, tray: bool = False) -> AppState:
    st: AppState = req.app.state.opa
    if st.multi_user or req.client is None or req.client.host not in LOOPBACK:
        raise HTTPException(403, detail={"code": "LOCAL_ONLY"})
    auth = req.headers.get("authorization", "")
    if auth.casefold().startswith("bearer opagent_pat_"):
        raise HTTPException(403, detail={"code": "UI_SESSION_REQUIRED"})
    # Tray bulk controls carry the launch header alone. It never substitutes for UI consent on data routes.
    if tray and st.launch_token and hmac.compare_digest(auth.encode(), f"Bearer {st.launch_token}".encode()):
        return st
    approvals.ui_only(req)
    return st


def local_sources() -> Any:
    """Only registered roots on the desktop that owns them, including temporarily disconnected disks."""
    return (
        select(source, worker.c.capabilities)
        .select_from(source.join(worker))
        .where(
            source.c.workspace_id == DEFAULT_WS,
            worker.c.capabilities["deployment"].astext == "desktop",
            worker.c.roots.contains(func.jsonb_build_array(func.jsonb_build_object("alias", source.c.root_alias))),
        )
    )


def checked_source(c: Any, st: AppState, sid: str) -> Any:
    s = c.execute(local_sources().where(source.c.id == sid).with_for_update(of=source)).first()
    if s is None:
        if not c.execute(select(source.c.id).where(source.c.id == sid)).scalar():
            raise HTTPException(404, detail={"code": "NOT_FOUND"})
        raise HTTPException(403, detail={"code": "LOCAL_ONLY"})
    preflight.enforce(c, st, "scan", {"source_id": sid})
    return s


def payload(s: Any) -> dict[str, Any]:
    return {
        "source_id": s.id,
        "root_alias": s.root_alias,
        "sub_path": s.sub_path,
        "include": ["**/*"] if s.include == routes_public.DEFAULT_INCLUDE else s.include,
        "exclude": s.exclude,
    }


def start(st: AppState, sid: str) -> str:
    with st.engine.begin() as c:
        s = checked_source(c, st, sid)  # the source row serialises two clicks
        existing = c.execute(
            select(operation.c.id).where(
                operation.c.type == "video.index",
                operation.c.subject["source_id"].astext == sid,
                operation.c.status.in_(ACTIVE),
            )
        ).scalar()
        if existing is not None:
            return str(existing)
        tid = uuid7(st.clock)
        c.execute(insert(worker_task).values(id=tid, kind="video_index", worker_id=s.worker_id, payload=payload(s)))
        ensure_operation(c, st.clock, tid, "video.index", {"kind": "task", "id": tid, "source_id": sid})
        c.execute(update(operation).where(operation.c.id == tid).values(worker_id=s.worker_id))
        return tid


def lease(c: Any, st: AppState, task: Any) -> Any:
    """New lease, new scan generation, so an orphaned Worker cannot publish over its successor."""
    # Resumed, it walks through the folder again. What was reported before stays the start of the bar (VID-IDX-004).
    before = c.scalar(select(operation.c.progress).where(operation.c.id == task.id)) or {}
    reached = {k: before[k] for k in ("done", "total", "fraction") if type(before.get(k)) in (int, float)}
    return c.execute(
        update(worker_task)
        .where(worker_task.c.id == task.id)
        .values(payload={**task.payload, "generation": uuid7(st.clock), "reached": reached})
        .returning(worker_task)
    ).one()


def onward(task: Any, progress: dict[str, Any]) -> dict[str, Any]:
    """This lease's report, put after what an earlier lease of the same work had reached. Never backwards."""
    old, now = task.payload.get("reached") or {}, dict(progress)
    if not old:
        return now
    if type(now.get("done")) is int and now.get("total") == old.get("total"):
        now["done"] = max(now["done"], old.get("done", 0))
    if type(now.get("fraction")) in (int, float):
        start = min(1.0, max(0.0, float(old.get("fraction", 0.0))))
        now["fraction"] = round(start + (1.0 - start) * now["fraction"], 4)
    return now


def recover(c: Any, clock: Any, worker_id: str | None = None, boot: str | None = None) -> None:
    stmt = select(worker_task).where(worker_task.c.kind == "video_index", worker_task.c.status == "leased")
    if worker_id is None:
        stmt = stmt.where(worker_task.c.lease_expires_at < clock.now())
    else:
        stmt = stmt.where(worker_task.c.worker_id == worker_id)
        if boot is not None:
            stmt = stmt.where(or_(worker_task.c.lease_boot.is_(None), worker_task.c.lease_boot != boot))
    for task in c.execute(stmt.with_for_update()).all():
        oid = task.id
        op = c.execute(select(operation).where(operation.c.id == oid).with_for_update()).one()
        status = "pending"
        if op.status in ("pausing", "paused"):
            set_op_status(c, clock, oid, "paused", "PAUSED_BY_USER")
            status = "done"
        elif op.status in ("cancelling", "cancelled"):
            set_op_status(c, clock, oid, "cancelled")
            status = "cancelled"
        else:
            if op.status == "running":
                set_op_status(c, clock, oid, "interrupted")
                set_op_status(c, clock, oid, "queued")
            c.execute(
                update(operation)
                .where(operation.c.id == oid)
                .values(progress={**(op.progress or {}), "auto_resumed": True})
            )
        c.execute(update(worker_task).where(worker_task.c.id == oid).values(status=status, lease_expires_at=None))


def control(c: Any, st: AppState, oid: str, action: str) -> None:
    """Same lock order as Worker progress and completion. A held lease must acknowledge stop."""
    task = c.execute(select(worker_task).where(worker_task.c.id == oid).with_for_update()).first()
    op = c.execute(select(operation).where(operation.c.id == oid).with_for_update()).one()
    if task is None or task.kind != "video_index" or op.status not in ACTIVE:
        return
    if action == "resume" and op.status == "paused":
        checked_source(c, st, task.payload["source_id"])
        set_op_status(c, st.clock, oid, "queued")
        c.execute(update(worker_task).where(worker_task.c.id == oid).values(status="pending", lease_expires_at=None))
    elif action == "pause" and op.status in ("running", "waiting", "queued"):
        if task.status == "leased":
            set_op_status(c, st.clock, oid, "pausing")
        else:
            if op.status == "queued":
                set_op_status(c, st.clock, oid, "waiting", "PAUSED_BY_USER")
            set_op_status(c, st.clock, oid, "paused", "PAUSED_BY_USER")
            c.execute(update(worker_task).where(worker_task.c.id == oid).values(status="done"))
    elif action == "cancel" and op.status not in ("pausing", "cancelling"):
        if task.status == "leased":
            set_op_status(c, st.clock, oid, "cancelling")
        else:
            set_op_status(c, st.clock, oid, "cancelled")
            c.execute(update(worker_task).where(worker_task.c.id == oid).values(status="cancelled"))
    elif action not in ("resume", "pause", "cancel"):
        raise HTTPException(404, detail={"code": "NOT_FOUND"})


def stopped(c: Any, task: Any) -> None:
    """Cancelled on the way: what is there stays, and the row says how many videos have no index (VID-IDX-005)."""
    sid = task.payload["source_id"]
    total = (c.scalar(select(operation.c.progress).where(operation.c.id == task.id)) or {}).get("total")
    if type(total) is not int:
        return
    have = c.scalar(select(func.count()).select_from(video).where(video.c.source_id == sid)) or 0
    result = {"indexed": have, "total": total, "missing": max(0, total - have)}
    c.execute(update(operation).where(operation.c.id == task.id).values(result=result))


def _vector(value: Any) -> str | None:
    if value is None:
        return None
    if not isinstance(value, list) or not 0 < len(value) <= 16_000 or not any(value):
        raise ValueError
    if not all(isinstance(x, (float, int)) and math.isfinite(x) and abs(x) <= 1e10 for x in value):
        raise ValueError
    return json.dumps(value, allow_nan=False)


def _validated(p: dict[str, Any], e: dict[str, Any], now: datetime) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    rel, sub = e["rel"], p["sub_path"].strip("/")
    if not isinstance(rel, str) or any(x in rel for x in ("\x00", "\\", ":")):
        raise ValueError
    if any(part in ("", ".", "..") for part in rel.split("/")) or (sub and not rel.startswith(sub + "/")):
        raise ValueError
    if not rel.lower().endswith(tuple(FORMATS)):
        raise ValueError
    modified = datetime.fromisoformat(e["modified_at"])
    identity = e.get("file_identity")
    if identity is not None and (not isinstance(identity, str) or not HASH.fullmatch(identity)):
        raise ValueError
    if modified.tzinfo is None or type(e["size_bytes"]) is not int or not 0 <= e["size_bytes"] < 2**63:
        raise ValueError
    created, origin = e.get("created_at"), e.get("created_source")
    if created is not None or origin is not None:
        stamp = creation_time(created, now)
        if stamp is None or origin not in ("container", "stream"):
            raise ValueError
        created = stamp.isoformat()
    duration = e.get("duration_ms")
    if duration is not None and (type(duration) is not int or not 0 < duration <= 604_800_000):
        raise ValueError
    frames: list[dict[str, Any]] = []
    if not isinstance(e["frames"], list):
        raise ValueError
    target = e.get("sample_target", len(e["frames"]))
    if type(target) is not int or not len(e["frames"]) <= target <= MAX_SAMPLES:
        raise ValueError
    preview, visual = e.get("preview_issue"), e.get("visual_issue")
    if (preview is not None and preview not in PREVIEW_ISSUES) or (visual is not None and visual not in VISUAL_ISSUES):
        raise ValueError
    for f in e["frames"]:
        at = f["at_ms"]
        if type(at) is not int or not 0 <= at < (duration or 1) or not HASH.fullmatch(f["hash"]):
            raise ValueError
        if frames and at <= frames[-1]["at_ms"]:
            raise ValueError
        frames.append({"at_ms": at, "hash": f["hash"], "vec": _vector(f.get("vec"))})
    fp = e.get("fingerprint")
    if any(f["vec"] is not None for f in frames):
        if not isinstance(fp, str) or not 0 < len(fp) <= 1024 or "\x00" in fp:
            raise ValueError
    else:
        fp = None
    return {
        "source_id": p["source_id"],
        "rel_path": rel,
        "name": rel.rsplit("/", 1)[-1],
        "size_bytes": e["size_bytes"],
        "modified_at": modified.isoformat(),
        "file_identity": identity,
        "created_at": created,
        "created_source": origin,
        "duration_ms": duration,
        "frames_ms": [f["at_ms"] for f in frames],
        "sample_target": target,
        "preview_issue": preview,
        "visual_issue": visual,
        "fingerprint": fp,
        "generation": p["generation"],
    }, frames


def accept_page(st: AppState, c: Any, task: Any, entries: list[dict[str, Any]]) -> None:
    try:
        if len(entries) > PAGE_SIZE:
            raise ValueError
        now = st.clock.now()
        page = [_validated(task.payload, e, now) for e in entries]
        if len({data["rel_path"] for data, _ in page}) != len(page):
            raise ValueError
    except (TypeError, OverflowError, ValueError, KeyError):
        raise HTTPException(422, detail={"code": "INVALID_ARGUMENT"}) from None
    values = [dict(id=uuid7(st.clock), **data) for data, _ in page]
    stmt = pg_insert(video).values(values)
    rows = c.execute(
        stmt.on_conflict_do_update(
            index_elements=["source_id", "rel_path"],
            set_={k: stmt.excluded[k] for k in values[0] if k not in ("id", "source_id", "rel_path")},
        ).returning(video.c.rel_path, video.c.id)
    )
    ids = dict(rows.all())
    c.execute(video_frame.delete().where(video_frame.c.video_id.in_(ids.values())))
    frames = [{"id": ids[data["rel_path"]], **frame} for data, group in page for frame in group]
    if frames:
        c.execute(
            text(
                "INSERT INTO video_frame (video_id,at_ms,content_hash,vec) "
                "VALUES (:id,:at_ms,:hash,CAST(:vec AS vector))"
            ),
            frames,
        )


def finish(c: Any, task: Any, result: dict[str, Any]) -> bool:
    """Compare against committed rows, not Worker counters. Never purge on a partial report."""
    sid, gen = task.payload["source_id"], task.payload["generation"]
    v = video.c
    counts = (
        c.execute(
            select(
                func.count().label("indexed"),
                func.count().filter(func.cardinality(v.frames_ms) > 0).label("previewed"),
                func.count(v.fingerprint).label("embedded"),
                *(func.count().filter(v.preview_issue == issue).label(issue) for issue in sorted(PREVIEW_ISSUES)),
                *(func.count().filter(v.visual_issue == issue).label(issue) for issue in sorted(VISUAL_ISSUES)),
            ).where(v.source_id == sid, v.generation == gen)
        )
        .mappings()
        .one()
    )
    if type(result.get("indexed")) is not int or result["indexed"] != counts["indexed"]:
        return False
    c.execute(video.delete().where(video.c.source_id == sid, video.c.generation != gen))
    c.execute(update(source).where(source.c.id == sid).values(status="online"))
    stats = {k: counts[k] for k in ("indexed", "previewed", "embedded", "partial")}
    stats["issues"] = {issue: counts[issue] for issue in PREVIEW_ISSUES | VISUAL_ISSUES if counts[issue]}
    c.execute(update(operation).where(operation.c.id == task.id).values(result=stats))
    return True
