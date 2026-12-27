"""Public REST API /api/v1 (docs/02 §5.1, §10.2)."""

from __future__ import annotations

from collections.abc import Sequence
from typing import Any, Literal

from fastapi import APIRouter, HTTPException, Request
from opagent_core.ids import uuid7
from opagent_core.state_machine import JobStatus
from opagent_db.schema import job, job_item, output_action, output_plan, result, source, worker, worker_task
from opagent_doctor.codes import problem
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import delete, func, insert, or_, select, update

from .db import set_job_status
from .output_space import output_space, plan_worker, space_params
from .state import DEFAULT_WS, AppState

router = APIRouter()
DEFAULT_INCLUDE = ["**/*.{jpg,jpeg,png,heic,heif,webp,tif,tiff,dng,cr3,nef,arw,raf}"]
DEFAULT_EXCLUDE = ["**/.opagent-trash/**", "**/.opagent-tmp-*", "**/@eaDir/**"]


def _st(req: Request) -> AppState:
    return req.app.state.opa  # type: ignore[no-any-return]


class SourceIn(BaseModel):
    root_alias: str
    sub_path: str = ""
    include: list[str] | None = None
    exclude: list[str] | None = None


class Target(BaseModel):
    root_alias: str
    sub_path: str = ""


class Thresholds(BaseModel):
    """What the sliders of 整理 can be set to. Nothing under 0.55 is ever accepted (ADR-0092); a lower ``review`` means
    0.55, the floor of every judged photo."""

    model_config = ConfigDict(extra="forbid")
    accept: float = Field(ge=0.55, le=1, allow_inf_nan=False)
    review: float = Field(ge=0, le=1, allow_inf_nan=False)


class JobIn(BaseModel):
    kind: str = "organize"
    source_id: str
    preset: str = "by-date"
    target: Target
    mode: str = "dry_run"
    action: Literal["copy", "move"] = "copy"  # 02 §6.2: copy by default; move is an advanced opt-in (ORG-004)
    advanced: dict[str, Any] = Field(default_factory=dict)
    models: dict[str, Any] | None = None  # {embed, vlm, pack}; None = the worker's configured backend
    categories: list[dict[str, Any]] | None = None  # preset "custom": [{key, name, description, examples}]
    queue_after: bool = False
    inference: dict[str, Any] | None = None  # {endpoint}: an external OpenAI-compatible server instead of the worker's
    thresholds: Thresholds | None = None  # this plan only; None = the library's


class PreflightIn(BaseModel):
    action: str
    params: dict[str, Any] = Field(default_factory=dict)
    fingerprint: str | None = None


@router.get("/capabilities")
def capabilities(req: Request) -> dict[str, Any]:
    st = _st(req)
    if st.multi_user:  # the self-hosted control plane: login, workspaces, members (v0.5); open before login
        return {
            "deployment": "controlplane",
            "single_user": False,
            "login": {"password": True, "oidc": bool(st.root.oidc)},
            "features": {"organize.by_date": True},
        }
    return {"deployment": "all-in-one", "single_user": True, "features": {"organize.by_date": True}}


@router.get("/roots")
def roots(req: Request) -> list[dict[str, Any]]:
    with _st(req).engine.begin() as c:
        rows = c.execute(select(worker.c.id, worker.c.roots)).all()
    return [{"worker_id": w, **r} for w, rs in rows for r in rs]


def worker_rpc(
    st: AppState,
    worker_id: str,
    kind: str,
    payload: dict[str, Any],
    timeout_s: float = 5.0,
    *,
    transient: bool = False,
) -> Any:
    """Synchronous request to a worker through the task queue (docs/02 §5.1 fs/browse is relayed to the worker)."""
    tid = uuid7(st.clock)
    with st.engine.begin() as c:
        c.execute(insert(worker_task).values(id=tid, kind=kind, worker_id=worker_id, payload=payload))
    try:
        return _wait_rpc(st, tid, timeout_s)
    finally:
        if transient:
            with st.engine.begin() as c:
                c.execute(delete(worker_task).where(worker_task.c.id == tid))


def _wait_rpc(st: AppState, tid: str, timeout_s: float) -> Any:
    import time

    deadline = st.clock.monotonic() + timeout_s
    while st.clock.monotonic() < deadline:
        with st.engine.begin() as c:
            r = c.execute(select(worker_task.c.status, worker_task.c.result).where(worker_task.c.id == tid)).first()
        if r is not None and r.status in ("done", "failed"):
            if r.status == "failed":
                raise HTTPException(409, detail={"code": "WORKER_RPC_FAILED", **(r.result or {})})
            return r.result
        time.sleep(0.03)  # noqa: TID251 - polling inside a threadpool handler
    with st.engine.begin() as c:
        c.execute(
            update(worker_task)
            .where(worker_task.c.id == tid, worker_task.c.status == "pending")
            .values(status="cancelled")
        )
    raise HTTPException(504, detail={"code": "WORKER_OFFLINE"})


def _root_owner(st: AppState, root: str) -> str:
    with st.engine.begin() as c:
        w = c.execute(select(worker.c.id, worker.c.roots)).all()
    owner = next((wid for wid, rs in w if any(r["alias"] == root for r in rs)), None)
    if owner is None:
        raise HTTPException(409, detail={"code": "FS_ROOT_NOT_ALLOWED"})
    return str(owner)


@router.get("/fs/browse")
def browse(root: str, req: Request, path: str = "") -> dict[str, Any]:
    st = _st(req)
    res = worker_rpc(st, _root_owner(st, root), "browse", {"root_alias": root, "path": path})
    return {"root": root, "path": path, "dirs": res["dirs"]}


@router.get("/fs/preview")
def folder_preview(root: str, req: Request, path: str = "") -> dict[str, Any]:
    """What a folder holds, before it is added (ADR-0029). A big folder takes the worker a few seconds to count."""
    st = _st(req)
    res = worker_rpc(st, _root_owner(st, root), "folder_preview", {"root_alias": root, "path": path}, timeout_s=30.0)
    return {"root": root, "path": path, **res}


@router.get("/fs/thumb")
def folder_thumb(root: str, path: str, req: Request) -> dict[str, Any]:
    """A sample photo of a folder that is not in the library: made on the worker, kept nowhere (ADR-0029)."""
    st = _st(req)
    owner = _root_owner(st, root)
    return dict(worker_rpc(st, owner, "folder_thumb", {"root_alias": root, "path": path}, timeout_s=15.0))


@router.post("/sources", status_code=201)
def create_source(body: SourceIn, req: Request) -> dict[str, Any]:
    st = _st(req)
    with st.engine.begin() as c:
        w = c.execute(select(worker.c.id, worker.c.roots)).all()
        owner = next((wid for wid, rs in w if any(r["alias"] == body.root_alias for r in rs)), None)
        if owner is None:
            raise HTTPException(403, detail={"code": "FS_ROOT_NOT_ALLOWED", "root_alias": body.root_alias})
        existing = c.execute(
            select(source.c.id).where(
                source.c.root_alias == body.root_alias, source.c.sub_path == body.sub_path.strip("/")
            )
        ).scalar()
        if existing is not None:  # one source per folder: rescans update locations in place (SCAN-005)
            return {"id": existing, "root_alias": body.root_alias, "sub_path": body.sub_path.strip("/")}
        sid = uuid7(st.clock)
        c.execute(
            insert(source).values(
                id=sid,
                workspace_id=DEFAULT_WS,
                worker_id=owner,
                root_alias=body.root_alias,
                sub_path=body.sub_path.strip("/"),
                include=body.include or DEFAULT_INCLUDE,
                exclude=body.exclude or DEFAULT_EXCLUDE,
            )
        )
    return {"id": sid, "root_alias": body.root_alias, "sub_path": body.sub_path.strip("/")}


@router.get("/sources")
def list_sources(req: Request) -> list[dict[str, Any]]:
    """The library's folders, each with its photos and how many have an AI result (IMP-033)."""
    from opagent_db.schema import asset_location, search_doc

    with _st(req).engine.begin() as c:
        photos = func.count(func.distinct(asset_location.c.asset_id))
        analysed = func.count(func.distinct(search_doc.c.asset_id)).filter(search_doc.c.category.is_not(None))
        rows = c.execute(
            select(
                source.c.id, source.c.root_alias, source.c.sub_path, photos.label("photos"), analysed.label("analysed")
            )
            .select_from(source)
            .outerjoin(
                asset_location,
                (asset_location.c.source_id == source.c.id) & asset_location.c.missing.is_(False),
            )
            .outerjoin(search_doc, search_doc.c.asset_id == asset_location.c.asset_id)
            .group_by(source.c.id)
            .order_by(source.c.root_alias, source.c.sub_path)
        )
        out = [dict(r._mapping) for r in rows]
        # a folder's whole tree, each photo once: its subfolders added later are folded into it on 匯入 (IMP-036)
        for s in out:
            inner = [
                o["id"]
                for o in out
                if o["root_alias"] == s["root_alias"]
                and (
                    s["sub_path"] == ""
                    or o["sub_path"] == s["sub_path"]
                    or o["sub_path"].startswith(s["sub_path"] + "/")
                )
            ]
            t = c.execute(
                select(photos, analysed)
                .select_from(asset_location)
                .outerjoin(search_doc, search_doc.c.asset_id == asset_location.c.asset_id)
                .where(asset_location.c.source_id.in_(inner), asset_location.c.missing.is_(False))
            ).one()
            s["tree_photos"], s["tree_analysed"] = int(t[0]), int(t[1])
        return out


@router.post("/preflight")
def preflight(body: PreflightIn, req: Request) -> dict[str, Any]:
    """06 §4.2: one engine for every action (opagent_api.preflight)."""
    from .preflight import run_preflight

    st = _st(req)
    with st.engine.begin() as c:
        perms = getattr(req.state, "opa_perms", None) if st.multi_user else None
        return run_preflight(c, st, body.action, body.params, body.fingerprint, perms=perms)


@router.post("/jobs", status_code=201)
def create_job(body: JobIn, req: Request) -> dict[str, Any]:
    st = _st(req)
    _in_order(body.thresholds)
    if body.action == "move" and not body.advanced.get("allow_move"):
        raise HTTPException(
            422, detail={"code": "MOVE_REQUIRES_ADVANCED", "fixes": [{"id": "open_advanced", "type": "open_settings"}]}
        )
    with st.engine.begin() as c:
        jid = start_job(st, c, body)
    return get_job(jid, req)


def _in_order(t: Thresholds | None) -> None:
    """Asking from a higher value than accepting leaves nothing to ask about: those photos went to 「其他」."""
    if t is not None and t.review > t.accept:
        raise HTTPException(422, detail={"code": "VALIDATION", "message": "thresholds: review is above accept"})


def start_job(st: AppState, c: Any, body: JobIn, extra: dict[str, Any] | None = None) -> str:
    """Create a job and its scan task in the caller's transaction (the UI, and watch-folder automations)."""
    s = c.execute(select(source).where(source.c.id == body.source_id)).first()
    if s is None:
        raise HTTPException(404, detail={"code": "NOT_FOUND"})
    from . import organize

    try:
        organize.preset(body.preset, body.categories, c)
    except KeyError:  # found only when the scan ended, it left a job nothing could finish or cancel (ORG-011)
        raise HTTPException(404, detail={"code": "PRESET_NOT_FOUND", "preset": body.preset}) from None
    organize.check_rules(c, body.preset, body.categories)
    organize.check_target(body.target.sub_path)
    from .preflight import enforce

    enforce(c, st, "job.start", body.model_dump())  # server-side enforcement (PF-073)
    jid = uuid7(st.clock)
    kept = {}
    if body.kind == "organize" and organize.task_config_for(body.preset, body.categories, c) is not None:
        from .labels import plan_thresholds

        kept = {"thresholds": plan_thresholds(c, body.thresholds.model_dump() if body.thresholds else None)}
    c.execute(
        insert(job).values(
            id=jid,
            workspace_id=DEFAULT_WS,
            kind=body.kind,
            status=JobStatus.queued.value,
            mode=body.mode,
            params={**body.model_dump(exclude={"thresholds"}), **(extra or {}), "worker_id": s.worker_id, **kept},
        )
    )
    from .operations import ensure_operation

    # visible in Activity (OP-001); job_kind tells 「AI 分析」 from 「整理」 (OP-020)
    # uses_ai: 依日期 asks no model; the card says 「整理 · 準備中…」, not 「AI 分析 · 載入 AI 模型」 (OP-025)
    uses_ai = organize.task_config_for(body.preset, body.categories, c) is not None
    ensure_operation(
        c, st.clock, jid, "job.label", {"kind": "job", "id": jid, "job_kind": body.kind, "uses_ai": uses_ai}
    )
    # never index the output folder when it lives inside the source (SCAN-024)
    inside = body.target.root_alias == s.root_alias and body.target.sub_path.strip("/")
    from .routes_viewer import scan_task

    t = scan_task(st, s, jid, [body.target.sub_path.strip("/")] if inside else [])
    if extra and extra.get("watch"):
        t["payload"]["watch"] = extra["watch"]
    c.execute(insert(worker_task).values(**t))
    return jid


WORK_FIELDS = (
    "id", "type", "status", "progress", "eta", "active_ms", "server_now_ms", "updated_at_ms", "waiting_reason"
)  # fmt: skip


def _job_work(c: Any, clock: Any, job_id: str) -> dict[str, Any] | None:
    """What this job is waited for right now: its scan while the folder is read, then its analysis. None once nothing
    runs for it. 整理 had a spinner and no number for as long as a plan took (ORG-054, invariant 9)."""
    from opagent_db.schema import operation

    from .operations import op_dict, with_clock

    tasks = select(worker_task.c.id).where(worker_task.c.job_id == job_id)
    rows = c.execute(
        select(operation).where(
            or_(operation.c.id == job_id, operation.c.id.in_(tasks)),
            operation.c.status.not_in(("succeeded", "failed", "cancelled")),
        )
    ).all()
    if not rows:
        return None
    row = min(rows, key=lambda r: (r.status in ("pending", "queued"), r.id == job_id, r.id))  # one at work first
    now = with_clock(c, clock, [op_dict(row)])[0]
    return {k: now.get(k) for k in WORK_FIELDS}


@router.get("/jobs/{job_id}")
def get_job(job_id: str, req: Request) -> dict[str, Any]:
    from opagent_db.schema import operation, review

    from . import queue as q

    with _st(req).engine.begin() as c:
        r = c.execute(select(job).where(job.c.id == job_id)).first()
        cnt = q.counters(c, job_id)
        if r is None:
            raise HTTPException(404, detail={"code": "NOT_FOUND"})
        waiting = c.execute(
            select(operation.c.waiting_reason)
            .join(worker_task, worker_task.c.id == operation.c.id)
            .where(worker_task.c.job_id == job_id, operation.c.status == "waiting")
            .limit(1)
        ).scalar()
        src_status = c.execute(select(source.c.status).where(source.c.id == (r.params or {}).get("source_id"))).scalar()
        pending = c.execute(
            select(func.count()).select_from(review).where(review.c.job_id == job_id, review.c.status == "pending")
        ).scalar_one()
        work = _job_work(c, _st(req).clock, job_id)
    d = dict(r._mapping)
    d["operation"] = work
    d["waiting_reason"] = waiting  # e.g. SOURCE_OFFLINE: waiting, not failed (SCAN-020)
    d["source_status"] = src_status
    d["reviews_pending"] = pending
    if cnt["total"]:
        d["counters"] = {**(d.get("counters") or {}), **cnt}
        to_infer = cnt["total"] - cnt["cached"]
        d["phases"] = {"cache_lookup": "done", "infer": "skipped" if to_infer == 0 else "running"}
    return {k: (v.isoformat() if hasattr(v, "isoformat") else v) for k, v in d.items()}


class PauseIn(BaseModel):
    mode: str = "graceful"


def _ensure_job_op(c: Any, st: AppState, job_id: str) -> None:
    from .operations import ensure_operation, set_op_status

    kind = c.execute(select(job.c.kind, job.c.status).where(job.c.id == job_id)).first()
    if kind is None:
        raise HTTPException(404, detail={"code": "NOT_FOUND"})
    ensure_operation(c, st.clock, job_id, "job.label", {"kind": "job", "id": job_id})
    if kind.status == "running":
        set_op_status(c, st.clock, job_id, "running")


@router.post("/jobs/{job_id}/pause")
def pause_job(job_id: str, req: Request, body: PauseIn | None = None) -> dict[str, Any]:
    """graceful: stop issuing leases, let leased batches finish; immediate: also give leases back (Q-009/Q-010)."""
    from . import queue as q

    st = _st(req)
    with st.engine.begin() as c:
        _ensure_job_op(c, st, job_id)
        set_job_status(c, job_id, JobStatus.paused, clock=st.clock)
        if body and body.mode == "immediate":
            leased = [
                r[0]
                for r in c.execute(
                    select(job_item.c.id, job_item.c.lease_owner).where(
                        job_item.c.job_id == job_id, job_item.c.status.in_(("leased", "running"))
                    )
                )
            ]
            owners = {r.lease_owner for r in c.execute(select(job_item.c.lease_owner).where(job_item.c.id.in_(leased)))}
            for w in owners:
                q.release(c, w, leased)
    return get_job(job_id, req)


@router.post("/jobs/{job_id}/resume")
def resume_job(job_id: str, req: Request) -> dict[str, Any]:
    st = _st(req)
    with st.engine.begin() as c:
        _ensure_job_op(c, st, job_id)
        set_job_status(c, job_id, JobStatus.running, clock=st.clock)
    return get_job(job_id, req)


class CancelIn(BaseModel):
    mode: Literal["graceful", "immediate"] = "graceful"
    confirm: bool = False


CANCEL_CONFIRM_ABOVE_S = 60.0


def _discard_estimate(c: Any, job_id: str) -> tuple[int, float]:
    """Work an immediate cancel throws away: photos in flight × measured seconds per photo (06 §5.3, OP-012)."""
    from opagent_db.schema import perf_observation

    owners = c.execute(
        select(job_item.c.lease_owner, func.count())
        .where(job_item.c.job_id == job_id, job_item.c.status.in_(("leased", "running")))
        .group_by(job_item.c.lease_owner)
    ).all()
    n = sum(k for _, k in owners)
    rate = c.execute(
        select(perf_observation.c.items_per_s)
        .where(
            perf_observation.c.worker_id.in_([o for o, _ in owners] or ["-"]),
            perf_observation.c.items_per_s.is_not(None),
        )
        .order_by(perf_observation.c.id.desc())
        .limit(1)
    ).scalar()
    per_item = 1.0 / float(rate) if rate else 2.0  # basis: observed, else a conservative prior
    return n, n * per_item


@router.post("/jobs/{job_id}/cancel")
def cancel_job(job_id: str, req: Request, body: CancelIn | None = None) -> dict[str, Any]:
    """running -> cancelling; pending items are cancelled; finished results are kept for the cache (Q-012).
    graceful lets the leased batch finish; immediate gives the leases back, after confirmation when that discards
    more than a minute of work (OP-012)."""
    from . import queue as q

    body = body or CancelIn()
    st = _st(req)
    with st.engine.begin() as c:
        if body.mode == "immediate":
            n, discard = _discard_estimate(c, job_id)
            if discard > CANCEL_CONFIRM_ABOVE_S and not body.confirm:
                raise HTTPException(
                    409, detail={"code": "CANCEL_DISCARDS_WORK", "n": n, "discard_s": round(discard, 1)}
                )
        cur = c.execute(select(job.c.status).where(job.c.id == job_id)).scalar()
        if cur != "applying":  # there the plan's own work stops; one made for the job stayed queued (VID-COPY-023)
            _ensure_job_op(c, st, job_id)
        if cur == "applying":  # stop between file actions; what is done stays done and can be undone (OUT-EXE-017)
            from opagent_db.schema import operation

            from .operations import ensure_operation, set_op_status
            from .routes_worker import end_held_apply

            for t in c.execute(
                select(worker_task)
                .where(
                    worker_task.c.job_id == job_id,
                    worker_task.c.kind == "apply",
                    worker_task.c.status.in_(("pending", "leased")),
                )
                .with_for_update()
            ):
                paused = (
                    c.scalar(select(operation.c.status).where(operation.c.id == t.id).with_for_update()) == "paused"
                )
                if paused and t.status == "pending" and "held" in t.payload:
                    end_held_apply(st, c, t)
                    continue
                if paused:  # its worker has not said what it did: it is asked, not guessed (OUT-EXE-035, 036)
                    set_op_status(c, st.clock, t.id, "running")
                if t.status == "leased" or t.lease_expires_at is not None:
                    # A previous lease may have written files. Only its Worker can reconcile the journal.
                    set_op_status(c, st.clock, t.id, "cancelling")
                    continue
                ensure_operation(c, st.clock, t.id, "output.apply", {"kind": "task", "id": t.id})
                set_op_status(c, st.clock, t.id, "cancelled")
                c.execute(update(worker_task).where(worker_task.c.id == t.id).values(status="cancelled"))
                c.execute(
                    update(output_plan)
                    .where(output_plan.c.id == t.payload["plan_id"], output_plan.c.job_id == job_id)
                    .values(status="cancelled")
                )
                set_job_status(c, job_id, JobStatus.completed, finished_at=st.clock.now())
        elif cur in ("queued", "paused"):
            set_job_status(c, job_id, JobStatus.cancelled, clock=st.clock)
        else:
            set_job_status(c, job_id, JobStatus.cancelling, clock=st.clock)
        if cur != "applying":
            c.execute(
                update(job_item)
                .where(job_item.c.job_id == job_id, job_item.c.status == "pending")
                .values(status="cancelled")
            )
        if cur != "applying" and body.mode == "immediate":  # give the in-flight batch back now
            leased = c.execute(
                select(job_item.c.id, job_item.c.lease_owner).where(
                    job_item.c.job_id == job_id, job_item.c.status.in_(("leased", "running"))
                )
            ).all()
            for owner in {r.lease_owner for r in leased}:
                q.release(c, owner, [r.id for r in leased if r.lease_owner == owner])
            c.execute(
                update(job_item)
                .where(job_item.c.job_id == job_id, job_item.c.status == "pending")
                .values(status="cancelled")
            )
        if cur != "applying":
            q.finish_cancel_if_idle(c, st.clock, job_id)
    return get_job(job_id, req)


class ReapplyIn(BaseModel):
    thresholds: dict[str, float]


@router.post("/jobs/{job_id}/reapply")
def reapply(job_id: str, body: ReapplyIn, req: Request) -> dict[str, Any]:
    """Only thresholds changed: re-run postprocess over stored results; no job items, no inference (Q-015)."""
    from collections import Counter

    from opagent_core.decide import Policy, redecide

    st = _st(req)
    pol = Policy(accept=body.thresholds.get("accept", 0.80), review=body.thresholds.get("review", 0.50))
    with st.engine.begin() as c:
        rows = c.execute(
            select(result.c.category, result.c.confidence, result.c.raw)
            .join(job_item, job_item.c.result_id == result.c.id)
            .where(job_item.c.job_id == job_id)
        ).all()
    counts: Counter[str] = Counter()
    for r in rows:  # pure recompute from stored stages (CORE-THR-017, ADR-0001)
        out = (r.raw or {}).get("output") or {}
        stages = (
            {"emb": out.get("scores"), "n_examples": out.get("n_examples", 1)}
            if out.get("stage") == "embedding"
            else {"vlm": {"category": r.category, "p": r.confidence or 0.0}}
        )
        counts[redecide(stages, pol).decision] += 1
    return {"job_id": job_id, "decisions": dict(counts)}


class PreviewIn(BaseModel):
    source_id: str
    preset: str = "by-content-12"
    categories: list[dict[str, Any]] | None = None  # preset "custom": [{key, name, description, examples}]
    target: Target | None = None
    k: int = 10
    seed: int = 42
    kind: str = "preview"


@router.post("/previews", status_code=201)
def create_preview(body: PreviewIn, req: Request) -> dict[str, Any]:
    """10-photo preview (stratified sample) on the interactive lane (Q-018/Q-023)."""
    st = _st(req)
    with st.engine.begin() as c:
        s = c.execute(select(source).where(source.c.id == body.source_id)).first()
        if s is None:
            raise HTTPException(404, detail={"code": "NOT_FOUND"})
        from . import organize

        try:
            organize.check_rules(c, body.preset, body.categories)
        except KeyError:
            raise HTTPException(404, detail={"code": "PRESET_NOT_FOUND", "preset": body.preset}) from None
        organize.check_target(body.target.sub_path if body.target else "")
        jid = uuid7(st.clock)
        params = body.model_dump()
        params["target"] = body.target.model_dump() if body.target else {"root_alias": s.root_alias, "sub_path": ""}
        c.execute(
            insert(job).values(
                id=jid, workspace_id=DEFAULT_WS, kind="preview", status=JobStatus.queued.value, params=params
            )
        )
        c.execute(
            insert(worker_task).values(
                id=uuid7(st.clock),
                kind="scan",
                job_id=jid,
                worker_id=s.worker_id,
                payload={
                    "job_id": jid,
                    "source_id": s.id,
                    "root_alias": s.root_alias,
                    "sub_path": s.sub_path,
                    "include": s.include,
                    "exclude": s.exclude,
                },
            )
        )
    return {"id": jid, "status": "running"}


class RerenderIn(BaseModel):
    thresholds: dict[str, float] | None = None
    path_template: str | None = None


def _preview_items(c: Any, j: Any, thresholds: dict[str, float] | None, template: str | None) -> list[dict[str, Any]]:
    from opagent_core.decide import Policy
    from opagent_core.planner import plan

    from . import organize

    pol = None
    if thresholds:  # only shown, never stored: brought into the range a plan would take
        accept = min(1.0, max(Policy().min_confidence, thresholds.get("accept", Policy().accept)))
        pol = Policy(accept=accept, review=min(accept, thresholds.get("review", Policy().review)))
    # None: what a plan made now would use (ORG-057)
    labels = organize.labels_for(c, j.id, pol)
    rows = [r for r in organize._source_assets(c, j.params["source_id"]) if r.asset_id in labels]
    planned = plan(
        organize.plan_items(c, j, rows, labels),
        j.params["preset"],
        "",
        template=template or organize.preset_template(c, j.params["preset"]),
    )
    by = {a.asset_id: a for a in planned}
    return [
        {
            "asset_id": r.asset_id,
            "ch": r.content_hash,
            "rel": r.rel_path,
            **labels[r.asset_id],
            "dst_rel": by[r.asset_id].dst_rel,
        }
        for r in rows
    ]


@router.get("/previews/{preview_id}")
def get_preview(preview_id: str, req: Request) -> dict[str, Any]:
    with _st(req).engine.begin() as c:
        j = c.execute(select(job).where(job.c.id == preview_id, job.c.kind == "preview")).first()
        if j is None:
            raise HTTPException(404, detail={"code": "NOT_FOUND"})
        ready = bool(j.params.get("preview_ready"))
        items = _preview_items(c, j, None, None) if ready else []
        from opagent_db.schema import job_item

        n_total = c.execute(select(func.count()).where(job_item.c.job_id == preview_id)).scalar_one()
        n_done = c.execute(
            select(func.count()).where(
                job_item.c.job_id == preview_id, job_item.c.status.in_(("done", "cached", "failed", "skipped"))
            )
        ).scalar_one()
        elapsed = (_st(req).clock.now() - j.created_at).total_seconds() if j.created_at else 0.0
        from .labels import thresholds_of, workspace_policy

        used = thresholds_of(workspace_policy(c))
    return {
        "id": preview_id,
        "status": "ready" if ready else "running",
        # how far the samples are, for the wizard while it waits (ORG-013, invariant 9)
        "progress": {"done": int(n_done), "total": int(n_total), "elapsed_s": round(max(0.0, elapsed), 1)},
        "items": items,
        "thresholds": used,  # where the sliders start
        "estimate": j.params.get("estimate"),  # library-wide forecast (ORG-007); null until the worker reports
    }


class TryIn(BaseModel):
    asset_id: str


@router.post("/previews/{preview_id}/try", status_code=201)
def try_one(preview_id: str, body: TryIn, req: Request) -> dict[str, Any]:
    """「試跑這張」: one photo through the cascade on the interactive lane; stages stream as SSE ``preview.stage``."""
    from opagent_db.schema import asset_location

    from . import organize

    st = _st(req)
    with st.engine.begin() as c:
        j = c.execute(select(job).where(job.c.id == preview_id, job.c.kind == "preview")).first()
        if j is None:
            raise HTTPException(404, detail={"code": "NOT_FOUND"})
        s = c.execute(select(source).where(source.c.id == j.params["source_id"])).first()
        if s is None:
            raise HTTPException(404, detail={"code": "NOT_FOUND"})
        loc = c.execute(
            select(asset_location.c.rel_path).where(
                asset_location.c.asset_id == body.asset_id, asset_location.c.source_id == s.id
            )
        ).first()
        if loc is None:
            raise HTTPException(404, detail={"code": "NOT_FOUND"})
        tid = uuid7(st.clock)
        tc = j.params.get("task_config") or organize.task_config_for(
            j.params.get("preset", "by-content-12"), j.params.get("categories"), c
        )
        c.execute(
            insert(worker_task).values(
                id=tid,
                kind="try_one",
                lane="interactive",
                job_id=preview_id,
                worker_id=s.worker_id,
                payload={"root_alias": s.root_alias, "rel": loc.rel_path, "asset_id": body.asset_id, "task_config": tc},
            )
        )
    return {"id": tid, "lane": "interactive", "status": "pending"}


@router.get("/previews/{preview_id}/try/{task_id}")
def get_try(preview_id: str, task_id: str, req: Request) -> dict[str, Any]:
    with _st(req).engine.begin() as c:
        t = c.execute(
            select(worker_task).where(worker_task.c.id == task_id, worker_task.c.job_id == preview_id)
        ).first()
    if t is None:
        raise HTTPException(404, detail={"code": "NOT_FOUND"})
    return {"id": t.id, "status": t.status, "result": t.result}


@router.post("/previews/{preview_id}/rerender")
def rerender_preview(preview_id: str, body: RerenderIn, req: Request) -> dict[str, Any]:
    """Changing thresholds or the path template re-renders from stored results: no inference (Q-024)."""
    with _st(req).engine.begin() as c:
        j = c.execute(select(job).where(job.c.id == preview_id, job.c.kind == "preview")).first()
        if j is None:
            raise HTTPException(404, detail={"code": "NOT_FOUND"})
        if body.path_template:
            from opagent_core.path_template import TemplateError, compile_template

            from .organize import template_refused

            try:
                compile_template(body.path_template)
            except TemplateError as e:
                raise template_refused(e) from None
        return {"id": preview_id, "items": _preview_items(c, j, body.thresholds, body.path_template)}


def _current_plan(c: Any, p: Any, j: Any) -> bool:
    if j.plan_id is not None:
        return bool(j.plan_id == p.id)
    # Older jobs may have no pointer. Never guess among two plans, even if only one still says "draft".
    return (
        c.execute(
            select(output_plan.c.id).where(output_plan.c.job_id == j.id, output_plan.c.id != p.id).limit(1)
        ).first()
        is None
    )


@router.get("/output-plans/{plan_id}")
def get_plan(plan_id: str, req: Request) -> dict[str, Any]:
    with _st(req).engine.begin() as c:
        p = c.execute(select(output_plan).where(output_plan.c.id == plan_id).with_for_update(read=True)).first()
        if p is None:
            raise HTTPException(404, detail={"code": "NOT_FOUND"})
        j = c.execute(
            select(job.c.id, job.c.kind, job.c.params, job.c.plan_id, job.c.status).where(job.c.id == p.job_id)
        ).one()
        params = j.params or {}
        status = "superseded" if p.status == "draft" and not _current_plan(c, p, j) else p.status
        hints: dict[str, Any] = {}
        if status == "draft" and params.get("outcome") != "discarded":
            hints["output_space"] = output_space(c, plan_id, plan_worker(c, j))
            if params.get("thresholds") and params.get("task_config"):
                from opagent_db.schema import review

                hints["thresholds"] = params["thresholds"]
                hints["reviews_pending"] = c.execute(  # these are in 「其他」 until someone answers
                    select(func.count())
                    .select_from(review)
                    .where(review.c.job_id == j.id, review.c.status == "pending")
                ).scalar_one()
        if status == "applying":  # what 「暫停」 and 「繼續」 act on, once a worker has it (OUT-EXE-032)
            from opagent_db.schema import operation

            run = c.execute(
                select(operation.c.id, operation.c.status, operation.c.waiting_reason)
                .join(worker_task, worker_task.c.id == operation.c.id)
                .where(
                    worker_task.c.job_id == p.job_id,
                    worker_task.c.kind == "apply",
                    worker_task.c.payload["plan_id"].astext == plan_id,
                    worker_task.c.status.in_(("pending", "leased")),
                )
            ).first()
            if run is not None:
                hints["run"] = {"operation_id": run.id, "status": run.status}
                if run.status == "paused" and run.waiting_reason != "PAUSED_BY_USER":
                    hints["run"]["reason"] = run.waiting_reason  # a full or unplugged drive (OUT-EXE-039)
        if params.get("origin") == "video":
            from . import video_index

            video_index.local_ui(req)
            hints["origin"] = "video"
            if isinstance(params.get("target"), dict) and params.get("layout"):  # to ask for the rest again
                hints["video_copy"] = {"target": params["target"], "layout": params["layout"]}
        if params.get("origin") in ("mcp", "assistant"):
            from .approvals import direct_blocker

            hints["origin"] = params["origin"]
            if (
                status == "draft"
                and params.get("outcome") != "discarded"
                and (blocker := direct_blocker(c, p, j, "apply"))
            ):
                hints["approval_blocker"] = blocker
        acts = c.execute(
            select(output_action).where(output_action.c.plan_id == plan_id).order_by(output_action.c.seq)
        ).all()
        from .video_copy import public_action

        items = [public_action({k: v for k, v in a._mapping.items() if k != "plan_id"}) for a in acts]
        if retried := _retried(c, plan_id):
            hints["retried"] = retried
        elif again := len(_retryable(p, j, acts)):
            hints["retryable"] = again  # 「重試這 N 個檔案」 (ORG-058)
        if status in ("undoing", "undone"):
            from .undo_progress import project_legacy, view

            hints["undo_progress"] = view(c, p, j, acts)
            if status == "undone":
                project_legacy(items)
        if status == "draft" and params.get("worker_id") and any(a.action == "move" for a in acts):
            # An alias can occur on several Workers. Use only the one designated for this plan. The executor
            # checks the actual root mode again, and move confirmations still cover the full requested count.
            roots = c.execute(select(worker.c.roots).where(worker.c.id == params["worker_id"])).scalar()
            read_only = {r["alias"] for r in roots or [] if r.get("mode", "ro") == "ro"}
            hints["read_only_moves"] = sum(a.action == "move" and a.src_alias in read_only for a in acts)
    return {
        "id": p.id,
        "job_id": p.job_id,
        "status": status,
        "summary": p.summary,
        **hints,
        "discarded": params.get("outcome") == "discarded",  # 捨棄 (ORG-018): a draft that can no longer be approved
        "outcome": _outcome(acts) if p.status not in ("draft", "superseded") else None,
        "actions": items,
    }


def _outcome(acts: Sequence[Any]) -> dict[str, int]:
    """What applying did: copied/moved, renamed because a different file had the name, identical copies skipped."""
    out = {"done": 0, "renamed": 0, "same_skipped": 0, "skipped": 0, "failed": 0}
    for a in acts:
        if a.status == "done":
            out["done"] += 1
            out["renamed"] += a.conflict == "exists_diff"
        elif a.status == "skipped" and a.conflict == "exists_same":
            out["same_skipped"] += 1
        elif a.status == "skipped":
            out["skipped"] += 1
        elif a.status == "failed":
            out["failed"] += 1
    return out


def _local_video(req: Request, j: Any) -> None:
    """A video draft is decided at the desktop that prepared it, never by a token or a shared server (ADR-0080)."""
    from . import video_copy, video_index

    if video_copy.is_video(j):
        video_index.local_ui(req)


def lock_plan_job(c: Any, plan_id: str) -> tuple[Any, Any]:
    p = c.execute(select(output_plan).where(output_plan.c.id == plan_id).with_for_update()).first()
    if p is None:
        raise HTTPException(404, detail={"code": "NOT_FOUND"})
    j = c.execute(select(job).where(job.c.id == p.job_id).with_for_update()).one()
    return p, j


def _plan_job(c: Any, plan_id: str) -> tuple[Any, Any]:
    p, j = lock_plan_job(c, plan_id)
    if p.status == "draft" and not _current_plan(c, p, j):
        raise HTTPException(409, detail={"code": "PLAN_NOT_DRAFT", "status": "superseded"})
    return p, j


MOVE_CONFIRM_TEXT_ABOVE = 10_000  # OUT-EXE-019 / 02 §6.2: very large move plans need a typed confirmation


class ApproveIn(BaseModel):
    move_confirmed: bool = False
    confirm_text: str | None = None


@router.post("/output-plans/{plan_id}/discard")
def discard(plan_id: str, req: Request) -> dict[str, Any]:
    """捨棄計畫 (ORG-018): a plan waiting for approval is closed without output, through the existing 「只標註不輸出」
    edge (awaiting_approval -> completed, CORE-SM-005). Nothing on disk is touched and nothing needs undoing; the plan
    stays a draft and the job says it was discarded. Again on a discarded plan: nothing more happens."""
    st = _st(req)
    with st.engine.begin() as c:
        p, j = _plan_job(c, plan_id)
        params = dict(j.params or {})
        if params.get("origin") in ("mcp", "assistant"):
            from .approvals import ui_only

            ui_only(req)
        _local_video(req, j)
        if params.get("outcome") == "discarded":
            return {"id": plan_id, "discarded": True}
        if j.status != "awaiting_approval" or p.status != "draft":
            raise HTTPException(409, detail={"code": "PLAN_NOT_DRAFT", "status": p.status})
        set_job_status(c, j.id, JobStatus.completed, clock=st.clock, finished_at=st.clock.now())
        c.execute(update(job).where(job.c.id == j.id).values(params={**params, "outcome": "discarded"}))
    return {"id": plan_id, "discarded": True}


@router.post("/output-plans/{plan_id}/approve")
def approve(plan_id: str, req: Request, body: ApproveIn | None = None) -> dict[str, Any]:
    st = _st(req)
    body = body or ApproveIn()
    with st.engine.begin() as c:
        p, j = _plan_job(c, plan_id)
        from .approvals import guard_direct

        _local_video(req, j)
        guard_direct(c, req, p, j, "apply")
        _approve_locked(st, c, p, j, body)
    return get_plan(plan_id, req)


def _approve_locked(st: AppState, c: Any, p: Any, j: Any, body: ApproveIn) -> None:
    """Same transaction as the user's decision and audit entry. Caller holds the plan and job locks."""
    plan_id = p.id
    if (j.params or {}).get("outcome") == "discarded" or j.status != "awaiting_approval":
        # a discarded draft stays a draft (CORE-SM-005): the job's state, not the plan's, says it is closed
        raise HTTPException(409, detail={"code": "PLAN_DISCARDED", "status": j.status})
    if p.status != "draft":
        raise HTTPException(409, detail={"code": "PLAN_NOT_DRAFT", "status": p.status})
    moves = c.execute(
        select(func.count())
        .select_from(output_action)
        .where(output_action.c.plan_id == plan_id, output_action.c.action == "move")
    ).scalar_one()
    if moves and not body.move_confirmed:
        raise HTTPException(409, detail={"code": "MOVE_NOT_CONFIRMED", "moves": moves})
    if moves > MOVE_CONFIRM_TEXT_ABOVE and body.confirm_text != f"MOVE {moves}":
        raise HTTPException(409, detail={"code": "CONFIRM_TEXT_REQUIRED", "expected": f"MOVE {moves}"})
    acts = c.execute(
        select(output_action).where(output_action.c.plan_id == plan_id).order_by(output_action.c.seq)
    ).all()
    origin = (j.params or {}).get("origin")
    if origin in ("mcp", "assistant"):
        # Historical proposals could name link operations the executor never implemented or create sidecars
        # with no metadata and a photo filename. Never reinterpret those as a copy or a blank file.
        ops = {a.action for a in acts}
        allowed_ops = {"copy"} if origin == "assistant" else {"copy", "move", "trash"}
        if len(ops) != 1 or not ops <= allowed_ops:
            raise HTTPException(409, detail={"code": "ACTION_UNSUPPORTED"})
    wid = plan_worker(c, j)
    if not wid:
        raise HTTPException(409, detail={"code": "PLAN_WORKER_UNAVAILABLE"})
    if (j.params or {}).get("preset") in ("selection", "person") or j.kind in ("trash", "cleanup"):
        from .routes_selection import verify_selection_plan

        verify_selection_plan(c, wid, plan_id, acts, person=(j.params or {}).get("preset") == "person")
    if j.kind == "cleanup":
        from .routes_duplicates import verify_kept

        verify_kept(c, wid, acts)
    from .video_copy import task_flags

    flags = task_flags(c, st, j, wid)
    if flags and (moves or any(a.action != "copy" or a.video_ref is None for a in acts) or not 1 <= len(acts) <= 20):
        raise HTTPException(409, detail={"code": "ACTION_UNSUPPORTED"})
    if not flags and any(a.video_ref is not None for a in acts):
        raise HTTPException(409, detail={"code": "ACTION_UNSUPPORTED"})
    blockers = [
        problem("DISK_INSUFFICIENT_OUTPUT", space_params(row), details=row)
        for row in output_space(c, plan_id, wid, lock=True)
        if row["insufficient"]
    ]
    if blockers:
        raise HTTPException(409, detail={"code": "PREFLIGHT_BLOCKED", "blockers": blockers, "warnings": []})
    set_job_status(c, j.id, JobStatus.applying)
    c.execute(
        update(output_plan).where(output_plan.c.id == plan_id).values(status="applying", approved_at=st.clock.now())
    )
    c.execute(
        insert(worker_task).values(
            id=uuid7(st.clock),
            kind="apply",
            job_id=j.id,
            worker_id=wid,
            payload={
                **flags,
                "plan_id": plan_id,
                "move_confirmed": bool(body.move_confirmed),
                "actions": [
                    {
                        "action_id": a.id,
                        "op": a.action,
                        "src_alias": a.src_alias,
                        "src_rel": a.src_rel,
                        "dst_alias": a.dst_alias,
                        "dst_rel": a.dst_rel,
                        "src_hash": a.src_hash,
                        **({"payload": a.payload} if a.payload is not None else {}),
                    }
                    for a in acts
                ],
            },
        )
    )


@router.post("/output-plans/{plan_id}/retry", status_code=201)
def retry_plan(plan_id: str, req: Request) -> dict[str, Any]:
    """The files a plan could not organise, as a new plan to look at and approve (ORG-058): the cause is put right by a
    person, and nothing is written before the approval, as with every plan (invariant 3). Asked again while that plan
    still waits: the same one."""
    from .approvals import ui_only
    from .operations import plan_made

    ui_only(req)
    st = _st(req)
    with st.engine.begin() as c:
        p, j = _plan_job(c, plan_id)
        params = j.params or {}
        if params.get("origin") or j.kind != "organize":  # an assistant's or a video's plan is made where it came from
            raise HTTPException(409, detail={"code": "ACTION_UNSUPPORTED"})
        waiting = c.execute(
            select(job.c.id, job.c.plan_id).where(
                job.c.status == "awaiting_approval", job.c.params["retry_of"].astext == plan_id
            )
        ).first()
        acts = c.execute(
            select(output_action).where(output_action.c.plan_id == plan_id).order_by(output_action.c.seq)
        ).all()
        rows = _retryable(p, j, acts)
        if waiting is not None:
            return {"job_id": waiting.id, "plan_id": waiting.plan_id, "count": len(rows)}
        if not rows or _retried(c, plan_id):
            raise HTTPException(409, detail={"code": "NOTHING_TO_RETRY"})
        jid, pid = uuid7(st.clock), uuid7(st.clock)
        kept = {k: params[k] for k in ("source_id", "target", "worker_id") if params.get(k)}
        kept["worker_id"] = plan_worker(c, j)
        c.execute(
            insert(job).values(
                id=jid,
                workspace_id=j.workspace_id,
                kind="organize",
                status="awaiting_approval",
                mode="dry_run",
                plan_id=pid,
                # as a selection: its photos are checked against the library again when it is approved
                params={**kept, "preset": "selection", "action": rows[0].action, "retry_of": plan_id},
            )
        )
        summary: dict[str, Any] = {op: sum(a.action == op for a in rows) for op in {a.action for a in rows}}
        summary |= {"total": len(rows), "folders": len({a.dst_rel.rpartition("/")[0] for a in rows})}
        c.execute(insert(output_plan).values(id=pid, job_id=jid, status="draft", summary=summary))
        keep = ("asset_id", "action", "src_alias", "src_rel", "dst_alias", "dst_rel", "src_hash", "date_source")
        c.execute(
            insert(output_action),
            [
                {"id": uuid7(st.clock), "plan_id": pid, "seq": i, **{k: a._mapping[k] for k in keep}}
                for i, a in enumerate(rows)
            ],
        )
        plan_made(c, st.clock, jid, pid, "organize")
    return {"job_id": jid, "plan_id": pid, "count": len(rows)}


# may have been written, or is kept on purpose: not simply tried again
_NOT_AGAIN = frozenset(
    {"APPLY_INTERRUPTED", "PLAN_STALE", "KEPT_COPY_MISSING", "KEPT_COPY_SAME_FILE", "KEPT_FOR_ANOTHER"}
)


def _retried(c: Any, plan_id: str) -> dict[str, str] | None:
    """The plan that has taken care of this one's leftovers; what failed there is retried from there."""
    row = c.execute(
        select(output_plan.c.id, output_plan.c.status)
        .join(job, job.c.id == output_plan.c.job_id)
        .where(
            job.c.params["retry_of"].astext == plan_id,
            output_plan.c.status.in_(("applying", "applied", "partially_applied")),
        )
        .order_by(output_plan.c.id.desc())
        .limit(1)
    ).first()
    return {"plan_id": row.id, "status": row.status} if row else None


def _retryable(p: Any, j: Any, acts: Sequence[Any]) -> list[Any]:
    """The copies and moves that were not carried out and can be asked for again: refused ones, and those a cancelled
    run never came to."""
    if p.status not in ("partially_applied", "failed", "cancelled") or j.kind != "organize":
        return []
    if (j.params or {}).get("origin"):
        return []
    return [
        a
        for a in acts
        if a.action in ("copy", "move")
        and (a.status == "failed" or (a.status == "planned" and p.status != "failed"))
        and a.error not in _NOT_AGAIN
    ]


@router.post("/output-plans/{plan_id}/undo")
def undo(plan_id: str, req: Request) -> dict[str, Any]:
    st = _st(req)
    with st.engine.begin() as c:
        p, j = _plan_job(c, plan_id)
        from .approvals import guard_direct

        _local_video(req, j)
        guard_direct(c, req, p, j, "undo")
        _undo_locked(st, c, p, j)
    return get_plan(plan_id, req)


def _undo_locked(st: AppState, c: Any, p: Any, j: Any, *, approval_id: str | None = None) -> None:
    """Same transaction as the user's decision and audit entry. Caller holds the plan and job locks."""
    from .undo_progress import enqueue

    plan_id = p.id
    if p.status not in ("applied", "partially_applied"):
        raise HTTPException(409, detail={"code": "PLAN_NOT_APPLIED", "status": p.status})
    if j.status != "completed" or not _current_plan(c, p, j):
        raise HTTPException(409, detail={"code": "PLAN_STALE"})
    wid = plan_worker(c, j)
    if not wid:
        raise HTTPException(409, detail={"code": "PLAN_WORKER_UNAVAILABLE"})
    from .video_copy import is_video

    if is_video(j) and not c.scalar(
        select(func.count())
        .select_from(output_action)
        .where(
            output_action.c.plan_id == plan_id,
            or_(output_action.c.status == "done", output_action.c.error == "APPLY_INTERRUPTED"),
        )
    ):
        # Every clip was already there. The local Worker refuses an empty video undo, so do not enter 「復原中」.
        raise HTTPException(409, detail={"code": "NOTHING_TO_UNDO"})
    set_job_status(c, j.id, JobStatus.undoing)
    c.execute(update(output_plan).where(output_plan.c.id == plan_id).values(status="undoing"))
    enqueue(st, c, p, j, wid, approval_id=approval_id)


@router.post("/output-plans/{plan_id}/undo/retry")
def retry_undo(plan_id: str, req: Request) -> dict[str, Any]:
    """A new, explicit UI decision. Only the blocked actions of the last direct undo are eligible."""
    from .approvals import ui_only
    from .undo_progress import enqueue

    ui_only(req)
    st = _st(req)
    with st.engine.begin() as c:
        p, j = lock_plan_job(c, plan_id)
        _local_video(req, j)
        if p.status != "undoing" or j.status != "undoing":
            raise HTTPException(409, detail={"code": "UNDO_NOT_BLOCKED"})
        wid = plan_worker(c, j)
        if not wid:
            raise HTTPException(409, detail={"code": "PLAN_STALE"})
        user = getattr(req.state, "opa_user", None) or {}
        enqueue(st, c, p, j, wid, retry_by=user.get("id") or "user")
    return get_plan(plan_id, req)
