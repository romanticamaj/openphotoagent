"""Local VLM assignment. Queue once, then check the lease and idle state again at registration (ADR-0068)."""

from __future__ import annotations

from datetime import datetime, timedelta
from typing import Any, Literal

from fastapi import APIRouter, HTTPException, Request
from opagent_core.ids import uuid7
from opagent_db.schema import event, job, worker, worker_task
from opagent_registry.compat import compat
from opagent_registry.loader import LoadedModel
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import insert, or_, select, update

from .state import AppState
from .video_index import local_ui

router = APIRouter()
KIND = "select_vlm"
ACTIVE = ("pending", "leased")
ACTIVE_JOBS = (
    "queued",
    "running",
    "planning",
    "paused",
    "applying",
    "awaiting_review",
    "awaiting_approval",
    "cancelling",
    "undoing",
)
USES_MODEL = ("download", "benchmark", "remove", "try_one", "estimate", "vlm_ask", "query_plan", "apply")
STALE = "MODEL_SELECTION_STALE"
BUSY = "MODEL_SELECTION_BUSY"
UNSUPPORTED = "MODEL_UNSUPPORTED"
ERRORS = {BUSY, STALE, UNSUPPORTED, "MODEL_VERIFICATION_FAILED", "RUNTIME_NOT_INSTALLED", "MODEL_PREFERENCE_FAILED"}


class SelectModel(BaseModel):
    model_config = ConfigDict(extra="forbid")
    mode: Literal["auto", "cpu"]
    variant: str = Field(min_length=1, max_length=160)
    expected: str = Field(min_length=1, max_length=64)


class SelectionReport(BaseModel):
    revision: str = Field(pattern=r"^[a-zA-Z0-9-]{1,64}$")
    checking: bool = False
    issue: Literal["MODEL_VERIFICATION_FAILED", "RUNTIME_NOT_INSTALLED", "MODEL_PREFERENCE_FAILED"] | None = None


def modes(m: LoadedModel, vid: str, ctx: dict[str, Any], level: str) -> list[str]:
    key = f"{m.key}@{vid}"
    if (
        not ctx.get("selection")
        or level not in ("ok", "degraded", "blocked")
        or m.source != "builtin"
        or m.status != "valid"
        or m.spec.kind != "vlm"
        or m.pin_state.get(vid) != "pinned"
        or m.spec.variant(vid).trust_remote_code is not False
        or m.spec.variant(vid).runtime != "llama.cpp"
        or ctx["model_state"].get(key, {}).get("verification") != "verified"
        or key not in ctx["inst"]
        or ctx["inst"][key].status != "installed"
        or (m.spec.license.requires_acceptance and m.key not in ctx["consents"])
    ):
        return []
    available = ["auto"] if level in ("ok", "degraded") else []
    reg = ctx["reg"]
    cpu = {k: p for k, p in reg.runtimes.items() if p.accel == "cpu"}
    if ctx["hw"].ram_gb and compat(m, vid, ctx["hw"], cpu).level in ("ok", "degraded"):
        available.append("cpu")
    return available


def _allowed(c: Any, st: AppState, wid: str, key: str, mode: str) -> bool:
    from .routes_models import _ctx, _variant_view

    ctx = _ctx(c, st, wid)
    mid, _, vid = key.partition("@")
    m = ctx["reg"].models.get(mid)
    return bool(
        m
        and m.status == "valid"
        and vid in {v.id for v in m.spec.variants}
        and mode in _variant_view(m, vid, ctx)["selection_modes"]
    )


def _expired(t: Any, caps: dict[str, Any], st: AppState) -> bool:
    now = st.clock.now()
    return (
        t.payload["boot_id"] != caps.get("boot_id")
        or datetime.fromisoformat(t.payload["expires_at"]) <= now
        or (t.status == "leased" and (t.lease_expires_at is None or t.lease_expires_at <= now))
    )


def _conflict(code: str) -> HTTPException:
    return HTTPException(409, detail={"code": code})


def _busy(c: Any, wid: str) -> bool:
    return bool(
        c.execute(select(job.c.id).where(job.c.status.in_(ACTIVE_JOBS)).limit(1)).first()
        or c.execute(
            select(worker_task.c.id)
            .where(
                worker_task.c.kind.in_(USES_MODEL),
                worker_task.c.status.in_(ACTIVE),
                or_(worker_task.c.worker_id == wid, worker_task.c.worker_id.is_(None)),
            )
            .limit(1)
        ).first()
    )


def _context(c: Any, wid: str, *, lock: bool) -> dict[str, Any]:
    query = select(worker.c.capabilities, worker.c.status).where(worker.c.id == wid)
    row = c.execute(query.with_for_update() if lock else query).first()
    if row is None:
        raise HTTPException(404, detail={"code": "WORKER_NOT_FOUND"})
    caps = row.capabilities or {}
    if caps.get("deployment") != "desktop":
        raise HTTPException(403, detail={"code": "LOCAL_ONLY"})
    if not caps.get("selection") or not caps.get("boot_id"):
        raise _conflict(UNSUPPORTED)
    if lock and row.status != "online":
        raise _conflict("WORKER_OFFLINE")
    return dict(caps)


def _tasks(wid: str) -> Any:
    return select(worker_task).where(worker_task.c.worker_id == wid, worker_task.c.kind == KIND)


def _status(t: Any, caps: dict[str, Any], st: AppState) -> dict[str, Any]:
    result = t.result or {}
    code = None
    if t.status in ACTIVE:
        expired = _expired(t, caps, st)
        status = "failed" if expired else "pending"
        code = STALE if expired else None
    elif t.status == "done" and result.get("status") == "selected":
        status = "selected"
    else:
        status = "failed"
        code = result.get("code") if result.get("code") in ERRORS else "MODEL_SELECTION_FAILED"
    return {"id": t.id, "status": status, "code": code, "variant": t.payload["variant"], "mode": t.payload["mode"]}


@router.get("/workers/{worker_id}/model-selection")
def selection_status(worker_id: str, req: Request, request_id: str | None = None) -> dict[str, Any]:
    st = local_ui(req)
    with st.engine.begin() as c:
        caps = _context(c, worker_id, lock=False)
        query = _tasks(worker_id)
        pending = c.execute(query.where(worker_task.c.status.in_(ACTIVE))).all()
        live = next((t for t in pending if not _expired(t, caps, st)), None)
        task = live if request_id is None else c.execute(query.where(worker_task.c.id == request_id)).first()
        if request_id is not None and task is None:
            raise HTTPException(404, detail={"code": "NOT_FOUND"})
        return {
            **caps["selection"],
            "busy": bool(live) or _busy(c, worker_id),
            "request": _status(task, caps, st) if task else None,
        }


@router.post("/workers/{worker_id}/model-selection", status_code=202)
def select_model(worker_id: str, body: SelectModel, req: Request) -> dict[str, str]:
    st = local_ui(req)
    with st.engine.begin() as c:
        caps = _context(c, worker_id, lock=True)
        info = caps["selection"]
        if body.expected != info["revision"]:
            raise _conflict(STALE)
        if info["checking"] or _busy(c, worker_id):
            raise _conflict(BUSY)
        for t in c.execute(_tasks(worker_id).where(worker_task.c.status.in_(ACTIVE)).with_for_update()):
            if not _expired(t, caps, st):
                raise _conflict(BUSY)
            c.execute(
                update(worker_task)
                .where(worker_task.c.id == t.id)
                .values(status="failed", result={"status": "failed", "code": STALE})
            )
        if not _allowed(c, st, worker_id, body.variant, body.mode):
            raise _conflict(UNSUPPORTED)
        rid = uuid7(st.clock)
        payload = {
            **body.model_dump(),
            "worker_id": worker_id,
            "boot_id": caps["boot_id"],
            "expires_at": (st.clock.now() + timedelta(seconds=90)).isoformat(),
        }
        c.execute(
            insert(worker_task).values(id=rid, worker_id=worker_id, kind=KIND, lane="interactive", payload=payload)
        )
        return {"request_id": rid}


def admit(c: Any, st: AppState, wid: str, rid: str, prev: dict[str, Any], caps: dict[str, Any]) -> None:
    """Called with the worker row locked. The caller cannot grant another boot's pending request."""
    task = c.execute(_tasks(wid).where(worker_task.c.id == rid).with_for_update()).first()
    boot = prev.get("boot_id")
    if (
        st.multi_user
        or prev.get("deployment") != "desktop"
        or caps.get("deployment") != "desktop"
        or task is None
        or task.status != "leased"
        or not boot
        or task.lease_boot != boot
        or caps.get("boot_id") != boot
        or _expired(task, prev, st)
        or prev.get("selection", {}).get("revision") != task.payload["expected"]
        or caps.get("selection", {}).get("revision") != rid
    ):
        raise _conflict(STALE)
    if _busy(c, wid):
        raise _conflict(BUSY)
    key, mode = task.payload["variant"], task.payload["mode"]
    state = caps.get("model_state", {}).get(key, {})
    if (
        state.get("verification") != "verified"
        or state.get("mode") != mode
        or (mode == "cpu" and state.get("device") != "CPU")
        or any(caps["models"].get(t, "").partition(":")[0] != key for t in ("caption", "tag"))
        or not _allowed(c, st, wid, key, mode)
    ):
        raise _conflict(UNSUPPORTED)
    # Stage only the assignment. A failed transport or an unwritable preference must not expose it.
    candidate = {k: caps[k] for k in ("models", "model_state", "selection")}
    c.execute(update(worker_task).where(worker_task.c.id == rid).values(result={"candidate": candidate}))


def finish(c: Any, task: Any, ok: bool, result: dict[str, Any]) -> tuple[bool, dict[str, str]]:
    """Publish only after the Worker acknowledged the local atomic preference change."""
    candidate = (task.result or {}).get("candidate")
    if ok and result.get("status") == "selected" and candidate:
        current = worker.c.capabilities
        updated = c.execute(
            update(worker)
            .where(
                worker.c.id == task.worker_id,
                current["boot_id"].astext == task.lease_boot,
                current["selection"]["revision"].astext == task.payload["expected"],
            )
            .values(capabilities=current.op("||")(candidate))
            .returning(worker.c.id)
        ).first()
        if updated:
            c.execute(insert(event).values(kind="model.assignment", payload={"worker_id": task.worker_id}))
            return True, {"status": "selected"}
    code = result.get("code")
    return False, {"status": "failed", "code": code if code in ERRORS else "MODEL_SELECTION_FAILED"}


def receipt(c: Any, st: AppState, rid: str, ok: bool, result: dict[str, Any]) -> dict[str, str]:
    """Accept or abandon the staged assignment once, even if the first HTTP response was lost."""
    wid, boot = result.get("selection_worker"), result.get("selection_boot")
    ignored = {"status": "ignored"}
    if st.multi_user or not isinstance(wid, str) or not isinstance(boot, str) or not boot:
        return ignored
    # Same lock order as select_model and admit. A retry can never supersede another request.
    caps = c.execute(select(worker.c.capabilities).where(worker.c.id == wid).with_for_update()).scalar() or {}
    if caps.get("deployment") != "desktop" or caps.get("boot_id") != boot:
        return ignored
    task = c.execute(_tasks(wid).where(worker_task.c.id == rid).with_for_update()).first()
    if task is None or task.lease_boot != boot or task.payload["boot_id"] != boot:
        return ignored
    revision = caps.get("selection", {}).get("revision")
    if task.status == "done" and revision == rid and (task.result or {}).get("status") == "selected":
        return {"status": "selected"}
    if task.status != "leased" or revision != task.payload["expected"]:
        return ignored
    if ok and result.get("status") == "selected":
        if _expired(task, caps, st):
            ok, result = False, {"code": STALE}
        elif _busy(c, wid):
            ok, result = False, {"code": BUSY}
        elif not _allowed(c, st, wid, task.payload["variant"], task.payload["mode"]):
            ok, result = False, {"code": UNSUPPORTED}
    published, outcome = finish(c, task, ok, result)
    c.execute(
        update(worker_task)
        .where(worker_task.c.id == rid)
        .values(status="done" if published else "failed", result=outcome)
    )
    return outcome
