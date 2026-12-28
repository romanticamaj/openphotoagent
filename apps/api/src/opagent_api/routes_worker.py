"""Worker protocol /worker-api/v1 (docs/02 §5.3): register, lease (SKIP LOCKED), complete."""

from __future__ import annotations

import time
from datetime import timedelta
from typing import Any, Literal

from fastapi import APIRouter, HTTPException, Request, Response
from opagent_core.ids import uuid7
from opagent_core.state_machine import JobStatus
from opagent_db.schema import (
    event,
    job,
    job_item,
    journal_mirror,
    operation,
    output_action,
    output_plan,
    source,
    worker,
    worker_task,
)
from pydantic import BaseModel, Field
from sqlalchemy import false, func, insert, or_, select, text, true, update
from sqlalchemy.dialects.postgresql import insert as pg_insert

from . import model_selection, organize, video_index, video_play
from . import queue as q
from .db import set_job_status, to_aware
from .operations import ensure_operation, observe_job, observe_progress, set_op_status
from .state import AppState

router = APIRouter()
TASK_OP_TYPES = {
    "scan": "scan",
    "video_index": "video.index",
    "video_copy_prepare": "video.copy.prepare",
    "video_play": "video.play",
    "apply": "output.apply",
    "undo": "output.undo",
    "download": "model.download",
    "basemap": "map.download",
    "remove": "model.remove",
    "benchmark": "benchmark.run",
    "embed_assets": "search.reindex",
}
LEASE_S = 120


def _st(req: Request) -> AppState:
    return req.app.state.opa  # type: ignore[no-any-return]


class ModelState(BaseModel):
    verification: Literal["verified", "corrupt"]
    device: str | None = Field(default=None, pattern=r"^[a-zA-Z0-9_-]{1,32}$")
    mode: Literal["auto", "cpu"] = "auto"


class RegisterIn(BaseModel):
    worker_id: str
    name: str = "local"
    roots: list[dict[str, str]]
    models: dict[str, str] = {}  # task -> model_fingerprint of the loaded/installed backend
    model_state: dict[str, ModelState] | None = None
    selection: model_selection.SelectionReport | None = None
    selection_request: str | None = None
    hw: dict[str, Any] | None = None  # doctor's hardware summary (compat input, 06 §1.2)
    protocol_version: str = "1.0"
    deployment: str = "desktop"
    gpu_requested: bool = False
    doctor: list[dict[str, Any]] = []  # failing/warning doctor results, as consumed by preflight
    doctor_results: list[dict[str, Any]] = []  # full results (06 §3.5)
    roots_status: dict[str, str] = {}  # alias -> ok | denied | unavailable
    packs_status: dict[str, Any] = {}
    disk_free: dict[str, int] | None = None
    output_volumes: dict[str, int] | None = None
    boot_id: str | None = None  # one per worker process: a new value means the previous process is gone
    output_replay: bool = False  # can reconcile a lost apply/undo with the local journal
    video_copy_v1: bool = Field(default=False, strict=True)
    video_play_v1: bool = Field(default=False, strict=True)
    video_probe_v1: bool = Field(default=False, strict=True)
    app_version: str | None = None  # the product version the worker was built as (desktop bundles must match)
    quick_suggest: bool = False


class LeaseIn(BaseModel):
    worker_id: str
    wait_s: float = 0.0
    exclude_kinds: list[str] = []
    only_kinds: list[str] | None = None  # the worker's side thread for quick reads (IMP-004)
    boot_id: str | None = None  # e.g. "download" while the worker's download slot is busy (06 §2.4)


class CompleteIn(BaseModel):
    result: dict[str, Any]
    ok: bool = True


@router.post("/register")
def register(body: RegisterIn, req: Request) -> dict[str, Any]:
    # never absolute paths; where one folder lies inside another, by their names (SRCH-DUP-024)
    nest = ("within", "within_rel")
    roots = [
        {"alias": r["alias"], "mode": r.get("mode", "ro"), **{k: r[k] for k in nest if k in r}} for r in body.roots
    ]
    st = _st(req)
    caps: dict[str, Any] = {
        "models": body.models,
        "hw": body.hw,
        "protocol_version": body.protocol_version,
        "deployment": body.deployment,
        "gpu_requested": body.gpu_requested,
        "doctor": body.doctor,
        "roots_status": body.roots_status,
        "packs_status": body.packs_status,
        "disk_free": body.disk_free or {},
        "output_volumes": body.output_volumes or {},
        "doctor_results": body.doctor_results,
        "boot_id": body.boot_id,
        "output_replay": body.output_replay,
        "video_copy_v1": body.video_copy_v1,
        "video_play_v1": body.video_play_v1,
        "video_probe_v1": body.video_probe_v1,
        "app_version": body.app_version,
        "quick_suggest": body.quick_suggest,
    }
    if body.deployment == "desktop" and body.model_state is not None:
        caps["model_state"] = {key: view.model_dump() for key, view in body.model_state.items()}
        if body.selection is not None and not st.multi_user:
            caps["selection"] = body.selection.model_dump()
    with st.engine.begin() as c:
        prev = (
            c.execute(select(worker.c.capabilities).where(worker.c.id == body.worker_id).with_for_update()).scalar()
            or {}
        )
        if body.selection_request:
            model_selection.admit(c, st, body.worker_id, body.selection_request, prev, caps)
            return {"worker_id": body.worker_id}
        if (
            prev.get("selection")
            and prev.get("boot_id") == body.boot_id
            and prev["selection"]["revision"] != caps.get("selection", {}).get("revision")
        ):
            raise HTTPException(409, detail={"code": "MODEL_SELECTION_STALE"})
        if "selection" in caps and any(prev.get(k) != caps[k] for k in ("models", "model_state", "selection")):
            c.execute(insert(event).values(kind="model.assignment", payload={"worker_id": body.worker_id}))
        before = {r["check_id"]: r["status"] for r in prev.get("doctor_results") or []}
        after = {r["check_id"]: r["status"] for r in body.doctor_results}
        changed = sorted(k for k in after if k in before and before[k] != after[k])
        # leases held by any other process of this worker are orphaned (restart, crash, kill -9)
        new_process = body.boot_id is None or prev.get("boot_id") != body.boot_id
        _recover_downloads(c, st, body.worker_id, body.boot_id)
        video_index.recover(c, st.clock, body.worker_id, body.boot_id)
        if body.output_replay:
            _settle_stuck_applies(c, st, body.worker_id)
            _recover_outputs(c, st, body.worker_id, body.boot_id)
        _settle_orphan_jobs(c, st)
        video_play.recover(c, st.clock, body.worker_id, body.boot_id)
        _recover_jobs(c, st, body.worker_id, body.boot_id, interrupt_running=new_process and bool(prev))
        if changed:  # preflight results depending on these checks must be recomputed (DOC-019)
            c.execute(
                insert(event).values(kind="doctor.changed", payload={"worker_id": body.worker_id, "checks": changed})
            )
        c.execute(
            pg_insert(worker)
            .values(
                id=body.worker_id,
                name=body.name,
                roots=roots,
                last_heartbeat_at=st.clock.now(),
                capabilities=caps,
                disk_free=body.disk_free,
            )
            .on_conflict_do_update(
                index_elements=["id"],
                set_={
                    "roots": roots,
                    "status": "online",
                    "last_heartbeat_at": st.clock.now(),
                    "capabilities": caps,
                    "disk_free": body.disk_free,
                },
            )
        )
    from .routes_remote import welcome

    with st.engine.begin() as c:
        return {"worker_id": body.worker_id, "welcome": welcome(st, c, body.protocol_version)}


def _recover_outputs(c: Any, st: AppState, worker_id: str, boot: str | None) -> None:
    """The previous process of this worker died with a plan (or its undo) in hand. The task goes back, and the new
    process reads the journal and goes on; the plan had stayed 「整理中」 with nobody on it (OUT-EXE-037). A process
    that registers again keeps what it has."""
    if boot is None:
        return
    t = worker_task.c
    c.execute(
        update(worker_task)
        .where(t.worker_id == worker_id, t.kind.in_(("apply", "undo")), t.status == "leased")
        .where(t.lease_boot.is_not(None), t.lease_boot != boot)
        # a lease that was held before: only a worker that can replay its journal takes it
        .values(status="pending", lease_expires_at=st.clock.now())
    )


def _recover_downloads(c: Any, st: AppState, worker_id: str, boot: str | None = None) -> None:
    """A (re)registering worker lost its in-flight downloads (crash, kill -9): mark them interrupted and re-queue
    them; the downloader resumes from its .part files (06 §2.2, §5.8; DL-014)."""
    from opagent_db.schema import operation

    rows = c.execute(
        select(worker_task.c.id).where(
            worker_task.c.worker_id == worker_id,
            worker_task.c.kind == "download",
            worker_task.c.status == "leased",
            or_(
                true() if boot is None else false(),
                worker_task.c.lease_boot.is_(None),
                worker_task.c.lease_boot != boot,
            ),
        )
    ).all()
    for (tid,) in rows:
        c.execute(update(worker_task).where(worker_task.c.id == tid).values(status="pending", lease_expires_at=None))
        op = c.execute(select(operation.c.status, operation.c.progress).where(operation.c.id == tid)).first()
        if op is None:
            continue
        if op.status == "running":
            set_op_status(c, st.clock, tid, "interrupted")
        set_op_status(c, st.clock, tid, "queued")
        c.execute(
            update(operation)
            .where(operation.c.id == tid)
            .values(progress={**(op.progress or {}), "auto_resumed": True})
        )


def _recover_jobs(
    c: Any, st: AppState, worker_id: str, boot: str | None = None, interrupt_running: bool = False
) -> None:
    """Items the previous process had leased are lost: give them back and pause their jobs as interrupted, so the
    person sees what stopped and continues it (06 §5.3 interrupted, invariant 9; OP-006)."""
    from opagent_db.schema import job_item

    from .operations import ensure_operation

    rows = c.execute(
        select(job_item.c.id, job_item.c.job_id).where(
            job_item.c.lease_owner == worker_id,
            job_item.c.status.in_(("leased", "running")),
            or_(true() if boot is None else false(), job_item.c.lease_boot.is_(None), job_item.c.lease_boot != boot),
        )
    ).all()
    jobs = {r.job_id for r in rows}
    if rows:
        q.release(c, worker_id, [r.id for r in rows])
    if interrupt_running:  # a new process: its running jobs stopped with the old one, leased or not
        from opagent_db.schema import source

        jobs |= {
            j
            for (j,) in c.execute(
                select(job.c.id)
                .join(source, source.c.id == job.c.params["source_id"].astext)
                .where(job.c.status == "running", source.c.worker_id == worker_id)
            )
        }
    for jid in sorted(jobs):
        jr = c.execute(select(job.c.status, job.c.kind, job.c.params).where(job.c.id == jid)).first()
        if jr is None or jr.status != "running":
            continue
        if jr.kind == "preview":  # its samples go with it: nothing to resume, nothing to warn about (OP-021)
            set_job_status(c, jid, JobStatus.cancelling, clock=st.clock)
            set_job_status(c, jid, JobStatus.cancelled, clock=st.clock, finished_at=st.clock.now())
            continue
        from opagent_db.schema import source as _src

        where = c.execute(
            select(_src.c.root_alias, _src.c.sub_path).where(_src.c.id == (jr.params or {}).get("source_id"))
        ).first()
        folder = ((where.sub_path or where.root_alias).rstrip("/").rsplit("/", 1)[-1]) if where else ""
        # what it was, for the 「上次有工作被中斷」 card: 「AI 分析（第19周）」, not 「整理」 (OP-021)
        subject = {"kind": "job", "id": jid, "job_kind": str(jr.kind), "folder": folder}
        ensure_operation(c, st.clock, jid, "job.label", subject)
        c.execute(update(operation).where(operation.c.id == jid).values(subject=subject))
        set_op_status(c, st.clock, jid, "running")
        set_op_status(c, st.clock, jid, "interrupted")
        set_job_status(c, jid, JobStatus.paused, clock=st.clock)


# A local-only task with a capability contract may only run on the exact process chosen by the API.
LOCAL_CAPABILITY_TASKS = {
    "quick_suggest": "quick_suggest",
    "video_copy_prepare": "video_copy_v1",
    "video_play": "video_play_v1",
}


def _lease_one(
    st: AppState,
    worker_id: str,
    exclude: list[str] | None = None,
    boot: str | None = None,
    only: list[str] | None = None,
) -> dict[str, Any] | None:
    with st.engine.begin() as c:
        registration = c.execute(
            update(worker)
            .where(worker.c.id == worker_id)
            .values(last_heartbeat_at=st.clock.now(), status="online")
            .returning(worker.c.capabilities)
        ).first()
        caps = registration.capabilities or {} if registration is not None else {}
        can_write = registration is not None and caps.get("boot_id") == boot
        local_kinds = [
            kind
            for kind, capability in LOCAL_CAPABILITY_TASKS.items()
            if boot and can_write and caps.get("deployment") == "desktop" and caps.get(capability) is True
        ]
        row = c.execute(
            text(
                "SELECT id, lease_expires_at FROM worker_task WHERE status='pending' "
                "AND (worker_id IS NULL OR worker_id=:w) "
                "AND (kind <> ALL(CAST(:bound AS text[])) OR (kind = ANY(CAST(:local AS text[])) "
                "AND worker_id=:w AND (payload->>'boot_id'=:boot OR "
                "(kind='video_copy_prepare' AND length(payload->>'boot_id')>0)) AND payload->>'local_only'='true')) "
                "AND ((kind <> 'video_copy_prepare' "
                "AND (kind NOT IN ('apply','undo') OR NOT (payload ? 'video_copy'))) "
                'OR (:video_copy AND worker_id=:w AND payload @> \'{"video_copy": true, "local_only": true}\')) '
                "AND (kind NOT IN ('apply','undo') OR (worker_id=:w AND :can_write "
                "AND (:can_replay OR (lease_expires_at IS NULL "
                "AND (kind <> 'undo' OR payload->>'undo_retry' IS DISTINCT FROM 'true'))))) "
                "AND NOT (kind = ANY(CAST(:ex AS text[]))) "
                "AND (CAST(:only AS text[]) IS NULL OR kind = ANY(CAST(:only AS text[]))) "
                # paused before it began: it waits for 「繼續」 (DL-036)
                # … and a download cancelled before it began never begins (DL-038)
                "AND NOT EXISTS (SELECT 1 FROM operation o WHERE o.id = worker_task.id AND (o.status = 'paused' "
                "OR (o.status = 'cancelled' AND worker_task.kind = 'download'))) "
                # what the person approved or asked does not wait behind another program's questions (MCP-RATE-010)
                "ORDER BY (kind = 'face_purge') DESC, (kind IN ('apply','undo')) DESC, "
                "(lane = 'interactive') DESC, coalesce((payload->'mcp'->>'outside')::boolean, false), created_at, id "
                "LIMIT 1 FOR UPDATE SKIP LOCKED"
            ),
            {
                "w": worker_id,
                "ex": list(exclude or []),
                "only": only,
                "can_write": can_write,
                "bound": list(LOCAL_CAPABILITY_TASKS),
                "local": local_kinds,
                "boot": boot,
                "can_replay": caps.get("output_replay") is True,
                "video_copy": not st.multi_user
                and "video_copy_prepare" in local_kinds
                and caps.get("output_replay") is True,
            },
        ).first()
        if row is None:
            return None
        t = c.execute(
            update(worker_task)
            .where(worker_task.c.id == row.id)
            .values(
                status="leased",
                worker_id=worker_id,
                lease_boot=boot,
                lease_expires_at=st.clock.now() + timedelta(seconds=LEASE_S),
            )
            .returning(worker_task)
        ).first()
        assert t is not None
        lease_id = t.id
        if t.kind == "video_copy_prepare" or (
            t.kind in ("apply", "undo") and (row.lease_expires_at is not None or t.payload.get("video_copy") is True)
        ):
            # Keep the Operation id stable. The Worker already echoes its opaque lease id in both callbacks.
            epoch = uuid7(st.clock)
            lease_id = f"{t.id}~{epoch}"
            payload = {**t.payload, "output_epoch": epoch}
            if payload.pop("held", None) is not None:
                payload["done_before"] = t.payload["held"]  # the count goes on from here (OUT-EXE-038)
            if t.kind == "video_copy_prepare":
                # A local restart may resume the same immutable selection on the original Worker only.
                payload["boot_id"] = boot
            t = c.execute(
                update(worker_task).where(worker_task.c.id == t.id).values(payload=payload).returning(worker_task)
            ).one()
        if t.kind in TASK_OP_TYPES:  # every long action is an Operation (06 §5, OP-001)
            media = {"media": "video"} if t.payload.get("video_copy") is True else {}
            if t.kind in ("apply", "undo") and "plan_id" in t.payload:  # the corner card leads back to it (ACT-030)
                media["run_of"] = t.payload["plan_id"]
            ensure_operation(c, st.clock, t.id, TASK_OP_TYPES[t.kind], {"kind": "task", "id": t.id, **media})
            set_op_status(c, st.clock, t.id, "running")
        if t.kind == "video_index":
            t = video_index.lease(c, st, t)
        if t.kind == "scan":
            if "scan_started_at" not in t.payload:
                payload = {**t.payload, "scan_started_at": st.clock.now().isoformat()}
                c.execute(update(worker_task).where(worker_task.c.id == t.id).values(payload=payload))
                t = c.execute(select(worker_task).where(worker_task.c.id == t.id)).one()
            js = c.execute(select(job.c.status).where(job.c.id == t.job_id)).scalar()
            if js == "queued":
                set_job_status(c, t.job_id, JobStatus.running, clock=st.clock)
        return {"id": lease_id, "kind": t.kind, "payload": t.payload}


@router.post("/lease")
def lease(body: LeaseIn, req: Request) -> Any:
    st = _st(req)
    if st.multi_user:  # a worker too old for this control plane gets no work (MU-WORKER-005)
        from .routes_remote import compatible

        with st.engine.begin() as c:
            if not compatible(st, c, body.worker_id):
                raise HTTPException(426, detail={"code": "UPGRADE_REQUIRED"})
    deadline = st.clock.monotonic() + body.wait_s
    while True:
        task = _lease_one(st, body.worker_id, body.exclude_kinds, body.boot_id, body.only_kinds)
        if task is not None:
            return task
        if st.clock.monotonic() >= deadline:
            return Response(status_code=204)
        time.sleep(0.05)  # noqa: TID251 - long-poll inside a threadpool request handler


class JournalIn(BaseModel):
    worker_id: str
    entries: list[dict[str, Any]]


class LeasesIn(BaseModel):
    worker_id: str
    boot_id: str | None = None
    paused_reason: str | None = None  # the worker's resource policy (battery, GPU busy, not idle; 06 §5)
    max_items: int = 16
    loaded_models: list[str] = []
    lanes: list[str] | None = None


POLICY_REASONS = ("PAUSED_ON_BATTERY", "PAUSED_GPU_CONTENDED", "PAUSED_NOT_IDLE")


def _policy_wait(c: Any, st: AppState, reason: str | None) -> None:
    """Running label jobs wait with the worker's reason; when it clears they run again (06 §5, DESK-023)."""
    from opagent_db.schema import job_item, operation

    if reason:
        busy = select(job_item.c.job_id).where(job_item.c.status == "pending").distinct()
        for (oid,) in c.execute(
            select(operation.c.id).where(
                operation.c.type == "job.label", operation.c.status == "running", operation.c.id.in_(busy)
            )
        ).all():
            set_op_status(c, st.clock, oid, "waiting", reason, only_from=("running",))
    else:
        for (oid,) in c.execute(
            select(operation.c.id).where(
                operation.c.type == "job.label",
                operation.c.status == "waiting",
                operation.c.waiting_reason.in_(POLICY_REASONS),
            )
        ).all():
            set_op_status(c, st.clock, oid, "running", only_from=("waiting",))


@router.post("/leases")
def leases(body: LeasesIn, req: Request) -> Any:
    st = _st(req)
    with st.engine.begin() as c:
        _policy_wait(c, st, body.paused_reason if body.paused_reason in POLICY_REASONS else None)
        if body.paused_reason in POLICY_REASONS:
            return Response(status_code=204)
        items = q.lease(c, st.clock, body.worker_id, body.max_items, body.loaded_models, body.lanes, body.boot_id)
    if not items:
        return Response(status_code=204)
    return {"items": items}


class HeartbeatIn(BaseModel):
    worker_id: str
    lease_ids: list[str] = []
    disk_free: dict[str, int] | None = None
    output_volumes: dict[str, int] | None = None


@router.post("/heartbeat")
def heartbeat(body: HeartbeatIn, req: Request) -> dict[str, Any]:
    st = _st(req)
    with st.engine.begin() as c:
        if body.disk_free is not None:
            c.execute(
                update(worker)
                .where(worker.c.id == body.worker_id)
                .values(
                    disk_free=body.disk_free,
                    capabilities=worker.c.capabilities.op("||")(
                        {"disk_free": body.disk_free, "output_volumes": body.output_volumes or {}}
                    ),
                    last_heartbeat_at=st.clock.now(),
                )
            )
        return {
            "extended": q.heartbeat(c, st.clock, body.worker_id, body.lease_ids),
            "abort": q.abort_list(c, body.worker_id, body.lease_ids),
        }


class ResultsIn(BaseModel):
    worker_id: str
    items: list[dict[str, Any]]


@router.post("/results")
def results(body: ResultsIn, req: Request) -> dict[str, int]:
    st = _st(req)
    with st.engine.begin() as c:
        out = q.report(c, st.clock, body.worker_id, body.items)
        ids = [i["job_item_id"] for i in body.items]
        for jid in c.execute(select(job_item.c.job_id).where(job_item.c.id.in_(ids)).distinct()).scalars():
            observe_job(c, st.clock, jid)
        return out


@router.post("/release")
def release(body: HeartbeatIn, req: Request) -> dict[str, int]:
    with _st(req).engine.begin() as c:
        return {"released": q.release(c, body.worker_id, body.lease_ids)}


@router.post("/sweep")
def sweep(req: Request) -> dict[str, int]:
    st = _st(req)
    with st.engine.begin() as c:
        return {"expired": q.sweep(c, st.clock)}


@router.post("/journal")
def mirror_journal(body: JournalIn, req: Request) -> dict[str, int]:
    """Idempotent CP mirror of the worker journal (OUT-JRN-005). The worker copy is authoritative:
    re-delivered entries are ignored, never rewritten."""
    rows = [
        {
            "worker_id": body.worker_id,
            "plan_id": e["plan_id"],
            "seq": e["seq"],
            "action_id": e["action_id"],
            "op": e["op"],
            "phase": e["phase"],
            "args": e.get("args") or {},
            "pre_state": e.get("pre_state") or {},
            "post_state": e.get("post_state"),
        }
        for e in body.entries
    ]
    if not rows:
        return {"inserted": 0}
    with _st(req).engine.begin() as c:
        res = c.execute(
            pg_insert(journal_mirror)
            .values(rows)
            .on_conflict_do_nothing(index_elements=["worker_id", "plan_id", "seq"])
        )
    return {"inserted": res.rowcount or 0}


class ProgressIn(BaseModel):
    progress: dict[str, Any] | None = None  # {done, total, unit, ...} for byte/item progress (downloads)
    events: list[dict[str, Any]] = []  # streamed stage events (ORG-008 try-one)
    entries: list[dict[str, Any]] = []
    cursor: str | None = None
    waiting_reason: str | None = None


def _owns_lease(c: Any, req: Request, t: Any, epoch: str) -> bool:
    if t is None or t.status != "leased":
        return False
    if _st(req).multi_user and getattr(req.state, "opa_worker", None) != t.worker_id:
        return False
    if t.kind == "video_copy_prepare" or (t.kind in ("apply", "undo") and "video_copy" in t.payload):
        caps = c.scalar(select(worker.c.capabilities).where(worker.c.id == t.worker_id)) or {}
        return bool(
            not _st(req).multi_user
            and t.worker_id
            and t.payload.get("video_copy") is True
            and t.payload.get("local_only") is True
            and epoch
            and t.payload.get("output_epoch") == epoch
            and t.lease_boot
            and t.lease_boot == caps.get("boot_id")
            and (t.kind != "video_copy_prepare" or t.lease_boot == t.payload.get("boot_id"))
            and caps.get("deployment") == "desktop"
            and caps.get("output_replay") is True
            and caps.get("video_copy_v1") is True
            and t.lease_expires_at
            and t.lease_expires_at > _st(req).clock.now()
        )
    if t.kind in LOCAL_CAPABILITY_TASKS:
        caps = c.scalar(select(worker.c.capabilities).where(worker.c.id == t.worker_id)) or {}
        return bool(
            not epoch
            and t.lease_boot
            and t.lease_boot == caps.get("boot_id") == t.payload.get("boot_id")
            and caps.get("deployment") == "desktop"
            and caps.get(LOCAL_CAPABILITY_TASKS[t.kind]) is True
            and t.lease_expires_at
            and t.lease_expires_at > _st(req).clock.now()
        )
    if t.kind not in ("apply", "undo"):
        return not epoch
    if not t.worker_id or t.payload.get("output_epoch", "") != epoch:
        return False
    current = c.execute(select(worker.c.capabilities).where(worker.c.id == t.worker_id)).first()
    return current is not None and (current.capabilities or {}).get("boot_id") == t.lease_boot


@router.post("/tasks/{task_id}/progress")
def task_progress(task_id: str, body: ProgressIn, req: Request) -> dict[str, Any]:
    """Scan pages (1,000 entries) with a resume cursor (SCAN-019); waiting states such as SOURCE_OFFLINE (SCAN-020)."""
    st = _st(req)
    task_id, _, epoch = task_id.partition("~")
    with st.engine.begin() as c:
        t = c.execute(select(worker_task).where(worker_task.c.id == task_id).with_for_update()).first()
        if not _owns_lease(c, req, t, epoch):
            if t is not None and t.kind in ("apply", "undo"):
                return {"status": "ignored", "control": "cancel"}
            return {"status": "ignored"}
        assert t is not None
        if t.kind == "video_index" and body.cursor != t.payload.get("generation"):
            return {"status": "ignored"}
        for ev in body.events:
            c.execute(insert(event).values(kind="preview.stage", payload={**ev, "task_id": task_id}))
        if body.entries:
            if t.kind == "video_index":
                video_index.accept_page(st, c, t, body.entries)
            else:
                organize.upsert_entries(st, c, t.payload["source_id"], body.entries)
        payload = dict(t.payload)
        if body.cursor is not None and t.kind != "video_index":
            payload["cursor"] = body.cursor
        c.execute(
            update(worker_task)
            .where(worker_task.c.id == task_id)
            .values(payload=payload, lease_expires_at=st.clock.now() + timedelta(seconds=LEASE_S))
        )

        # held until this report is written: a pause pressed after a plain read was overwritten (DL-039)
        op = c.execute(select(operation.c.status).where(operation.c.id == task_id).with_for_update()).first()
        op_status = op.status if op else None
        if body.progress is not None and t.kind == "video_index":
            body.progress = video_index.onward(t, body.progress)
        if body.progress is not None and op is not None:
            keep = c.execute(select(operation.c.progress).where(operation.c.id == task_id)).scalar() or {}
            sticky = {k: keep[k] for k in ("auto_resumed",) if k in keep}  # 「已自動繼續」 outlives new progress
            c.execute(update(operation).where(operation.c.id == task_id).values(progress={**body.progress, **sticky}))
            if op_status not in ("paused", "pausing") and not body.waiting_reason:
                observe_progress(c, st.clock, task_id, body.progress)
        if body.waiting_reason:
            set_op_status(c, st.clock, task_id, "waiting", body.waiting_reason)
            if body.waiting_reason == "SOURCE_OFFLINE" and t.payload.get("source_id"):
                c.execute(update(source).where(source.c.id == t.payload["source_id"]).values(status="offline"))
        elif t.kind in TASK_OP_TYPES and op_status not in ("paused", "pausing", "cancelling", "cancelled"):
            set_op_status(c, st.clock, task_id, "running")
    # control channel: the worker checks this after each progress report (06 §2.2 true pause/cancel)
    control = {"paused": "pause", "pausing": "pause", "cancelling": "cancel", "cancelled": "cancel"}.get(
        op_status or ""
    )
    return {"status": "ok", "control": control}


def _op_now(c: Any, op_id: str) -> str | None:
    """The operation's status, held until this report is written. Read without that, a 繼續 or 取消 pressed at the same
    moment and this report each missed the other, and a download stayed "running" with nobody on it (DL-040)."""
    return c.scalar(  # type: ignore[no-any-return]
        select(operation.c.status).where(operation.c.id == op_id).with_for_update()
    )


@router.post("/tasks/{task_id}/complete")
def complete(task_id: str, body: CompleteIn, req: Request) -> dict[str, str]:
    st = _st(req)
    task_id, _, epoch = task_id.partition("~")
    with st.engine.begin() as c:
        if "selection_boot" in body.result:
            return {"status": "ignored"} if epoch else model_selection.receipt(c, st, task_id, body.ok, body.result)
        t = c.execute(select(worker_task).where(worker_task.c.id == task_id).with_for_update()).first()
        if not _owns_lease(c, req, t, epoch):
            return {"status": "ignored"}  # idempotent re-delivery
        assert t is not None
        if t.kind == "select_vlm":
            if (t.result or {}).get("candidate"):
                return {"status": "ignored"}  # a staged assignment requires a boot-bound receipt
            body.ok, body.result = model_selection.finish(c, t, False, body.result)
        if t.kind == "apply":
            # a full or unplugged drive stops it like 「暫停」: not over, and it goes on from there (OUT-EXE-039)
            waits = body.result.get("status") == "waiting" and t.payload.get("video_copy") is not True
            stopped = body.ok and (waits or body.result.get("status") == "paused")
            if stopped and _hold_apply(st, c, t, body.result):
                return {"status": "ok"}
            if not stopped and _op_now(c, t.id) == "paused":  # 「暫停」 on the last file: nothing was left
                set_op_status(c, st.clock, t.id, "running")
        if t.kind == "undo":
            body.ok, body.result = _on_undo(st, c, t, body.ok, body.result)
        if t.kind == "video_copy_prepare":
            from . import video_copy

            body.ok, body.result = video_copy.finish(st, c, t, body.ok, body.result)
        if t.kind == "video_play":
            body.ok, body.result = video_play.finish(st, c, t, body.ok, body.result)
        if t.kind == "video_index":
            if body.result.get("generation") != t.payload.get("generation"):
                return {"status": "ignored"}
            # A click can arrive between the last progress response and /complete.
            op_status = _op_now(c, t.id)
            if op_status in ("pausing", "cancelling"):
                body.result["status"] = "paused" if op_status == "pausing" else "cancelled"
            elif not body.ok or body.result.get("status") == "failed":
                c.execute(update(operation).where(operation.c.id == t.id).values(error={"code": "VIDEO_INDEX_FAILED"}))
            elif body.result.get("status") not in ("paused", "cancelled", "waiting") and not video_index.finish(
                c, t, body.result
            ):
                body.ok = False
                c.execute(
                    update(operation).where(operation.c.id == t.id).values(error={"code": "VIDEO_INDEX_INCOMPLETE"})
                )
            elif body.result.get("status") not in ("paused", "cancelled", "waiting"):
                video_play.sweep(st, c)
            if body.result.get("status") == "cancelled":
                video_index.stopped(c, t)
        # 繼續 pressed before the worker had stopped for 暫停: there was no finished task to queue again then, so it is
        # queued here, and goes on from its .part (DL-035)
        if (
            t.kind == "download"
            and body.result.get("status") == "paused"
            and not body.result.get("waiting_reason")
            and _op_now(c, t.id) == "running"
        ):
            again = {"status": "pending", "lease_expires_at": None}
            c.execute(update(worker_task).where(worker_task.c.id == task_id).values(**again))
            return {"status": "ok"}
        c.execute(
            update(worker_task)
            .where(worker_task.c.id == task_id)
            .values(status="done" if body.ok else "failed", result=body.result)
        )
        from .routes_bench import on_benchmark_complete
        from .routes_caption import on_captions_embedded
        from .routes_models import on_download_complete, on_remove_complete

        handler = {
            "scan": _on_scan,
            "apply": _on_apply,
            "estimate": _on_estimate,
            "download": on_download_complete,
            "remove": on_remove_complete,
            "benchmark": on_benchmark_complete,
            "embed_captions": on_captions_embedded,
        }.get(t.kind)
        if t.kind == "apply" and body.ok:
            # the worker reports before each file, never after the last one: 29 of 30 for ever (MCP-TOOL-049)
            n = {"done": len(body.result.get("results") or []), "total": len(t.payload.get("actions") or [])}
            c.execute(update(operation).where(operation.c.id == t.id).values(progress={**n, "unit": "files"}))
        if t.kind in TASK_OP_TYPES:
            waiting = body.result.get("status") == "waiting"
            rs = body.result.get("status")
            now = _op_now(c, t.id)
            if t.kind == "download" and rs == "paused" and now in ("cancelling", "cancelled"):
                from .routes_models import drop_parts

                drop_parts(c, st, t.id)  # it stopped for 「暫停」 and kept them; 「取消」 came after
            if now == "cancelling":  # it has ended, however it did: nothing else would ever end it (DL-044)
                set_op_status(c, st.clock, t.id, "cancelled")
            elif rs == "paused" and body.result.get("waiting_reason"):  # paused_auto, e.g. disk full (DL-011)
                set_op_status(c, st.clock, t.id, "waiting", body.result["waiting_reason"])
            elif rs == "paused":  # resume re-queues the task and the download continues from its .part
                set_op_status(c, st.clock, t.id, "paused", "PAUSED_BY_USER")  # confirms a pausing op
            elif rs == "cancelled":  # the worker stopped as asked; what it finished stays (OUT-EXE-017)
                set_op_status(c, st.clock, t.id, "cancelled")
            else:
                set_op_status(
                    c,
                    st.clock,
                    t.id,
                    "waiting" if waiting else "succeeded" if body.ok and rs != "failed" else "failed",
                    body.result.get("waiting_reason") if waiting else None,
                )
        if handler and body.ok:
            handler(st, c, t, body.result)
            if t.kind == "download":
                _face_model_download(st, c, t, body.result, True)
        elif t.kind == "apply":
            _on_apply_broke(st, c, t)
        elif t.kind == "download":
            _face_model_download(st, c, t, body.result, False)
        elif t.kind == "embed_captions":
            from .routes_caption import on_captions_failed

            on_captions_failed(st, c, t, body.result)
        elif handler and t.job_id and t.kind == "scan":
            set_job_status(c, t.job_id, JobStatus.failed, error=str(body.result.get("error")))
    return {"status": "ok"}


def _face_model_download(st: AppState, c: Any, t: Any, result: dict[str, Any], ok: bool) -> None:
    from .face_model import on_download

    on_download(st, c, t, result, ok)


def _on_scan(st: AppState, c: Any, t: Any, result: dict[str, Any]) -> None:
    c.execute(update(source).where(source.c.id == t.payload["source_id"]).values(status="online"))
    organize.upsert_entries(st, c, t.payload["source_id"], result.get("entries") or [])
    _index_source(c, t.payload["source_id"])
    organize.finish_scan(st, c, t)
    if t.payload.get("watch") and t.job_id is None:
        from .routes_watch import after_watch_scan

        after_watch_scan(st, c, t)


def _index_source(c: Any, src_id: str) -> None:
    """Scanned photos are searchable by date, folder and file name before any model has run (05 §2)."""
    from opagent_db.schema import asset_location, index_outbox

    from . import labels

    c.execute(
        index_outbox.insert().from_select(
            ["asset_id"],
            select(asset_location.c.asset_id).where(
                asset_location.c.source_id == src_id, asset_location.c.missing.is_(False)
            ),
        )
    )
    labels.drain_index(c)


def _on_estimate(st: AppState, c: Any, t: Any, result: dict[str, Any]) -> None:
    organize.finish_estimate(st, c, t.payload["job_id"], result)


def _hold_apply(st: AppState, c: Any, t: Any, result: dict[str, Any]) -> bool:
    """The worker stopped between two files because of 「暫停」 (OUT-EXE-032). The plan is not over: what was done is
    written down and the task goes back. Nobody takes it while its operation is paused, and the worker that takes it
    after 「繼續」 reads its own journal first, as after a restart. False when it was ended meanwhile."""
    if _op_now(c, t.id) in ("cancelling", "cancelled"):
        result["status"] = "partially_applied" if result["results"] else "cancelled"
        return False
    organize.mark_trashed(c, _newly_done(c, t.payload["plan_id"], result["results"]), t.worker_id)
    _record_actions(c, t.payload["plan_id"], result["results"])
    n = {"done": len(result["results"]), "total": len(t.payload.get("actions") or []), "unit": "files"}
    c.execute(update(operation).where(operation.c.id == t.id).values(progress=n))
    if result.get("status") == "waiting":
        set_op_status(c, st.clock, t.id, "pausing", only_from=("running",))
    why = result.get("waiting_reason") or "PAUSED_BY_USER"
    set_op_status(c, st.clock, t.id, "paused", why, only_from=("pausing",))
    # a lease that was held before: only a worker that can replay its journal takes it. ``held``: the rows written
    # above are all there is. A paused task without it lost its worker, and only the journal knows (OUT-EXE-035)
    # nor are they when a drive went in the middle of a file: cancelled then, the worker is asked (OUT-EXE-040)
    known = {} if result.get("status") == "waiting" else {"held": n["done"]}
    payload = {k: v for k, v in t.payload.items() if k != "held"} | known
    back = {"status": "pending", "lease_expires_at": st.clock.now(), "payload": payload}
    c.execute(update(worker_task).where(worker_task.c.id == t.id).values(**back))
    return True


def end_held_apply(st: AppState, c: Any, t: Any) -> None:
    """「停在這裡」 on a paused plan (OUT-EXE-033): the worker has said what it did, so nothing is asked of it."""
    set_op_status(c, st.clock, t.id, "cancelled")
    c.execute(update(worker_task).where(worker_task.c.id == t.id).values(status="cancelled"))
    a = output_action.c
    acts = c.execute(
        select(a.id, a.status, a.error, a.dst_rel, a.conflict)
        .where(a.plan_id == t.payload["plan_id"], a.status != "planned")
        .order_by(a.seq)
    ).all()
    rows = [{"action_id": r.id, **{k: getattr(r, k) for k in ("status", "error", "dst_rel", "conflict")}} for r in acts]
    _on_apply(st, c, t, {"results": rows})


def _newly_done(c: Any, pid: str, results: list[dict[str, Any]]) -> list[str]:
    """The files this report says went, that no earlier report of the plan had: a paused plan names them all again at
    the end, and one put back meanwhile is not gone (TRASH-031)."""
    a = output_action.c
    known = set(c.execute(select(a.id).where(a.plan_id == pid, a.status == "done")).scalars())
    return [r["action_id"] for r in results if r["status"] == "done" and r["action_id"] not in known]


def _record_actions(c: Any, pid: str, results: list[dict[str, Any]]) -> int:
    done = 0
    for r in results:
        c.execute(
            update(output_action)
            .where(output_action.c.plan_id == pid, output_action.c.id == r["action_id"])
            .values(
                status=r["status"],
                error=r.get("error"),
                dst_rel=r.get("dst_rel") or output_action.c.dst_rel,
                conflict=r.get("conflict") or "none",
            )
        )
        done += r["status"] == "done"
    return done


def _on_apply(st: AppState, c: Any, t: Any, result: dict[str, Any]) -> None:
    from .undo_progress import UNSURE

    pid = t.payload["plan_id"]
    organize.mark_trashed(c, _newly_done(c, pid, result["results"]), t.worker_id)
    lost = [r["action_id"] for r in result["results"] if r.get("error") == "KEPT_COPY_MISSING"]
    organize.mark_kept_missing(c, pid, lost, t.worker_id)
    done = _record_actions(c, pid, result["results"])
    failed = sum(r["status"] == "failed" for r in result["results"])
    total = c.execute(
        select(func.count()).select_from(output_action).where(output_action.c.plan_id == pid)
    ).scalar_one()
    stopped = len(result["results"]) < total  # cancelled/paused between actions (OUT-EXE-017)
    codes = [r.get("error") for r in result["results"] if r["status"] == "failed"]
    nothing_done = failed == total and total > 0
    if stopped and not done:
        status = "cancelled"
    elif nothing_done and not UNSURE.intersection(codes):
        status = "failed"  # nothing was written, so there is nothing to undo (OUT-EXE-026)
    elif stopped or failed:
        status = "partially_applied"  # undo stays open where files may have been written (OUT-EXE-029)
    else:
        status = "applied"  # identical copies skipped still count as applied
    c.execute(update(output_plan).where(output_plan.c.id == pid).values(status=status))
    set_job_status(
        c,
        t.job_id,
        JobStatus.completed,
        finished_at=st.clock.now(),
        counters={"total": total, "done": done, "failed": failed},
        **({"error": str(codes[0] or "COPY_FAILED")} if nothing_done else {}),
    )
    if nothing_done:
        c.execute(
            update(operation).where(operation.c.id == t.id).values(error={"code": str(codes[0] or "COPY_FAILED")})
        )


def _on_apply_broke(st: AppState, c: Any, t: Any) -> None:
    """The worker could not even say what it had done (its journal is unreadable, or the task was refused before it
    began). The plan ends with a code; "applying" with nobody on it could not be left (OUT-EXE-027). Files may have been
    written, so it can be undone (OUT-EXE-029). What the worker said is not kept: it may name files."""
    acts = c.execute(select(output_action.c.id).where(output_action.c.plan_id == t.payload["plan_id"])).scalars()
    rows = [{"action_id": a, "status": "failed", "error": "APPLY_INTERRUPTED"} for a in acts]
    _on_apply(st, c, t, {"results": rows})


def _settle_stuck_applies(c: Any, st: AppState, worker_id: str) -> None:
    """Plans an earlier version left "applying" after their task had failed. The task is given back as cancelled: the
    worker reads its journal and reports what was done, and does nothing more (OUT-EXE-028)."""
    for tid in c.execute(
        select(worker_task.c.id)
        .join(job, job.c.id == worker_task.c.job_id)
        .join(output_plan, output_plan.c.id == worker_task.c.payload["plan_id"].astext)
        .where(
            worker_task.c.kind == "apply",
            worker_task.c.status == "failed",
            worker_task.c.worker_id == worker_id,
            job.c.status == "applying",
            output_plan.c.status == "applying",
        )
    ).scalars():
        # a lease that was held before: only a worker that can replay its journal takes it
        back = {"status": "pending", "lease_expires_at": st.clock.now()}
        c.execute(update(worker_task).where(worker_task.c.id == tid).values(**back))
        ensure_operation(c, st.clock, tid, "output.apply", {"kind": "task", "id": tid})
        for s in ("queued", "running", "cancelling"):
            set_op_status(c, st.clock, tid, s)


def _settle_orphan_jobs(c: Any, st: AppState) -> None:
    """Stopping a copy made a queued entry for a job that was past its analysis, and nothing ever ended it
    (VID-COPY-023). Its job is over: so is the entry."""
    over = [s.value for s in (JobStatus.completed, JobStatus.undone, JobStatus.cancelled, JobStatus.failed)]
    for oid in c.execute(
        select(operation.c.id)
        .join(job, job.c.id == operation.c.id)
        .where(operation.c.type == "job.label", operation.c.status == "queued", job.c.status.in_(over))
    ).scalars():
        set_op_status(c, st.clock, oid, "cancelled")


def _on_undo(st: AppState, c: Any, t: Any, ok: bool, result: dict[str, Any]) -> tuple[bool, dict[str, Any]]:
    from .undo_progress import finish

    complete, report = finish(c, t, ok, result)
    status = c.scalar(select(operation.c.status).where(operation.c.id == t.id).with_for_update())
    if status == "pausing":
        set_op_status(c, st.clock, t.id, "paused", "PAUSED_BY_USER")
        status = "paused"
    if status in ("paused", "cancelling", "cancelled"):
        # Close this attempt. Nothing re-enqueues its conflicts without an explicit new decision.
        report["status"] = "cancelled"
    return complete, report


_ = to_aware  # re-exported for planners reading stored dates
