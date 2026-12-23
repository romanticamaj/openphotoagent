"""Operation persistence and Job -> Operation projection (06 §5.1, §5.3, §5.8)."""

from __future__ import annotations

from typing import Any

from opagent_core.eta import eta_active_s, live_eta, suspend_eta
from opagent_core.operation import OP_TRANSITIONS, OpStatus
from opagent_db.schema import event, operation, operation_event
from sqlalchemy import func, insert, select, update

# job status -> operation status path (06 §5.1: the Job is projected to an Operation 1:1)
_PROJECTION = {
    "queued": ["queued"],
    "running": ["running"],
    "paused": ["pausing", "paused"],
    "cancelling": ["cancelling"],
    "cancelled": ["cancelled"],
    "failed": ["failed"],
    "awaiting_review": ["succeeded"],
    "awaiting_approval": ["succeeded"],
    "completed": ["succeeded"],
}


def ensure_operation(conn: Any, clock: Any, op_id: str, op_type: str, subject: dict[str, Any] | None = None) -> None:
    if conn.execute(select(operation.c.id).where(operation.c.id == op_id)).first() is None:
        now = clock.now()
        conn.execute(
            insert(operation).values(
                id=op_id, type=op_type, status="queued", subject=subject, seq=1, updated_at=now, heartbeat_at=now
            )
        )
        conn.execute(insert(operation_event).values(operation_id=op_id, seq=1, kind="operation.created", at=now))
        conn.execute(
            insert(event).values(
                kind="operation.created",
                at=now,
                payload={
                    "v": 1,
                    "id": op_id,
                    "seq": 1,
                    "type": op_type,
                    "status": "queued",
                    "server_time": now.isoformat(),
                },
            )
        )


WORKING = ("running", "pausing", "cancelling")  # a Worker is still at it until it has confirmed


def _stretches(conn: Any, ids: list[str]) -> dict[str, Any]:
    """When each operation got the status it has."""
    e = operation_event.c
    return {
        r.operation_id: r.at
        for r in conn.execute(
            select(e.operation_id, func.max(e.at).label("at"))
            .where(e.operation_id.in_(ids), e.kind.in_(("operation.created", "operation.status")))
            .group_by(e.operation_id)
        )
    }


def _clock_columns(conn: Any, op_id: str, status: str, now: Any) -> dict[str, int]:
    """The time spent in the status that ends now: worked, paused, or neither (queued, waiting for something)."""
    name = "active_ms" if status in WORKING else "paused_ms" if status == "paused" else None
    since = _stretches(conn, [op_id]).get(op_id) if name else None
    return {name: _ms(now - since)} if name and since else {}


def _ms(delta: Any) -> int:
    return max(0, round(float(delta.total_seconds()) * 1000))


def with_clock(conn: Any, clock: Any, ops: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Worked and paused time up to this answer, and when it was given, so an elapsed time does not start again at
    every reload (invariant 9, VID-IDX-001). The browser adds what passes afterwards."""
    now = clock.now()
    live = {o["id"]: "paused_ms" if o["status"] == "paused" else "active_ms" for o in ops}
    since = _stretches(conn, [o["id"] for o in ops if o["status"] in (*WORKING, "paused")])
    for o in ops:
        if o["id"] in since:
            o[live[o["id"]]] = int(o[live[o["id"]]] or 0) + _ms(now - since[o["id"]])
        o["server_now_ms"] = o["updated_at_ms"] = round(now.timestamp() * 1000)
    return ops


def set_op_status(
    conn: Any,
    clock: Any,
    op_id: str,
    target: str,
    waiting_reason: str | None = None,
    only_from: tuple[str, ...] | None = None,
) -> None:
    """``only_from``: for a caller that decided on a status it read earlier. It is looked at again under the lock, or a
    pause pressed in between is overwritten (OP-026)."""
    row = conn.execute(
        select(operation.c.status, operation.c.seq, operation.c.type, operation.c.eta, operation.c.started_at)
        .where(operation.c.id == op_id)
        .with_for_update()
    ).first()
    if row is None or row.status == target or (only_from is not None and row.status not in only_from):
        return
    cur = OpStatus(row.status)
    if (cur, OpStatus(target)) not in OP_TRANSITIONS:
        # paused -> running must go through queued (06 §5.3)
        if (cur, OpStatus.queued) in OP_TRANSITIONS and (OpStatus.queued, OpStatus(target)) in OP_TRANSITIONS:
            set_op_status(conn, clock, op_id, "queued")
            return set_op_status(conn, clock, op_id, target, waiting_reason)
        return None
    now = clock.now()
    seq = row.seq + 1
    spent = _clock_columns(conn, op_id, row.status, now)
    if row.eta and target == "succeeded":
        _record_observation(conn, clock, op_id, row.type, row.eta)
    conn.execute(
        update(operation)
        .where(operation.c.id == op_id)
        .values(
            eta=suspend_eta(row.eta, now.timestamp()) if row.eta and target != "running" else row.eta,
            status=target,
            seq=seq,
            updated_at=now,
            waiting_reason=waiting_reason,
            finished_at=now if target in ("succeeded", "failed", "cancelled") else None,
            # the first time it runs (OP-020): Activity's elapsed time and the card's 「已經過」 start here
            started_at=row.started_at or (now if target == "running" else None),
            **{name: operation.c[name] + ms for name, ms in spent.items()},
        )
    )
    conn.execute(
        insert(operation_event).values(
            operation_id=op_id,
            seq=seq,
            kind="operation.status",
            payload={"status": target, "waiting_reason": waiting_reason},
            at=now,
        )
    )
    conn.execute(
        insert(event).values(
            kind="operation.status",
            at=now,
            payload={
                "v": 1,
                "id": op_id,
                "type": row.type,  # lets the desktop UI pick which finished work raises an OS notification
                "seq": seq,
                "status": target,
                "waiting_reason": waiting_reason,
                "server_time": now.isoformat(),
            },
        )
    )
    return None


def project_job(conn: Any, clock: Any, job_id: str, job_status: str) -> None:
    for target in _PROJECTION.get(job_status, []):
        set_op_status(conn, clock, job_id, target, "PAUSED_BY_USER" if target == "paused" else None)


PROGRESS_WRITE_S = 2.0  # 06 §5.8: snapshot at most every 2 s
SAMPLE_EVERY_S = 60.0  # one progress sample per minute in operation_event
RETENTION_OK_DAYS, RETENTION_FAILED_DAYS, RETENTION_MAX = 30, 90, 500


class OperationWriter:
    """Throttled progress persistence; status changes are written immediately (OP-005)."""

    def __init__(self, engine: Any, clock: Any) -> None:
        self.engine, self.clock = engine, clock
        self._last_write: dict[str, float] = {}
        self._last_sample: dict[str, float] = {}

    def progress(self, op_id: str, fraction: float, **extra: Any) -> int:
        t = self.clock.monotonic()
        if t - self._last_write.get(op_id, -1e9) < PROGRESS_WRITE_S:
            return 0
        self._last_write[op_id] = t
        with self.engine.begin() as c:
            row = c.execute(select(operation.c.seq, operation.c.progress).where(operation.c.id == op_id)).first()
            if row is None:
                return 0
            seq = row.seq + 1
            prog = {**(row.progress or {}), **extra, "fraction": fraction}
            c.execute(
                update(operation)
                .where(operation.c.id == op_id)
                .values(progress=prog, seq=seq, updated_at=self.clock.now())
            )
            if t - self._last_sample.get(op_id, -1e9) >= SAMPLE_EVERY_S:
                self._last_sample[op_id] = t
                c.execute(
                    insert(operation_event).values(
                        operation_id=op_id,
                        seq=seq,
                        kind="progress.sample",
                        payload={"fraction": fraction},
                        at=self.clock.now(),
                    )
                )
        return 1

    def status(self, op_id: str, target: str, waiting_reason: str | None = None) -> None:
        with self.engine.begin() as c:
            set_op_status(c, self.clock, op_id, target, waiting_reason)


def complete_operation(
    conn: Any,
    clock: Any,
    op_id: str,
    worker_id: str | None = None,
    variant: str | None = None,
    items: int = 0,
    seconds: float = 0.0,
    predicted_p50: float | None = None,
    predicted_p10: float | None = None,
    predicted_p90: float | None = None,
    bytes_total: int = 0,
) -> None:
    """Success: write perf_observation and eta_calibration (06 §5.8 觀測回寫, OP-015)."""
    from opagent_db.schema import eta_calibration, perf_observation

    op_type = conn.execute(select(operation.c.type).where(operation.c.id == op_id)).scalar_one()
    now = clock.now()
    conn.execute(
        insert(perf_observation).values(
            worker_id=worker_id,
            variant=variant,
            op_type=op_type,
            at=now,
            items_per_s=items / seconds if seconds > 0 and items else None,
            bytes_per_s=bytes_total / seconds if seconds > 0 and bytes_total else None,
        )
    )
    if predicted_p50:
        covered = None if predicted_p10 is None or predicted_p90 is None else predicted_p10 <= seconds <= predicted_p90
        conn.execute(
            insert(eta_calibration).values(
                operation_id=op_id,
                op_type=op_type,
                predicted_p50=predicted_p50,
                predicted_p10=predicted_p10,
                predicted_p90=predicted_p90,
                actual_s=seconds,
                ratio=seconds / predicted_p50,
                covered=covered,
                at=now,
            )
        )
    set_op_status(conn, clock, op_id, "succeeded")


def sweep_retention(conn: Any, clock: Any) -> int:
    """Succeeded/cancelled kept 30 days, failed 90 days, at most 500 finished operations (OP-007)."""
    from datetime import timedelta

    from sqlalchemy import delete

    now = clock.now()
    n = 0
    for statuses, days in ((("succeeded", "cancelled"), RETENTION_OK_DAYS), (("failed",), RETENTION_FAILED_DAYS)):
        ids = [
            r[0]
            for r in conn.execute(
                select(operation.c.id).where(
                    operation.c.status.in_(statuses), operation.c.finished_at < now - timedelta(days=days)
                )
            )
        ]
        n += _delete_ops(conn, ids)
    finished = [
        r[0]
        for r in conn.execute(
            select(operation.c.id)
            .where(operation.c.status.in_(("succeeded", "cancelled", "failed")))
            .order_by(operation.c.finished_at.desc(), operation.c.id.desc())
            .offset(RETENTION_MAX)
        )
    ]
    n += _delete_ops(conn, finished)
    _ = delete
    return n


def _delete_ops(conn: Any, ids: list[str]) -> int:
    from sqlalchemy import delete

    if not ids:
        return 0
    conn.execute(delete(operation_event).where(operation_event.c.operation_id.in_(ids)))
    conn.execute(delete(operation).where(operation.c.id.in_(ids)))
    return len(ids)


def op_problem(d: dict[str, Any]) -> dict[str, Any] | None:
    """The catalog problem behind a failed or waiting Operation, with its fixes (06 §4.3, §5): the same shape a
    preflight blocker has, so every surface renders the same ProblemCard."""
    from opagent_doctor.codes import CATALOG, problem

    if d.get("status") == "failed":
        res = d.get("result") or {}
        code = res.get("error_code")
        if code:
            return problem(str(code), dict(res.get("details") or {}))
    if d.get("status") == "waiting" and d.get("waiting_reason") in CATALOG:
        code = str(d["waiting_reason"])
        host = (d.get("subject") or {}).get("host") or "huggingface.co"
        params = {"host": host} if code.startswith("NET_") else {}
        return problem(code, params)
    return None


def op_dict(row: Any) -> dict[str, Any]:
    d = dict(row._mapping)
    if d.get("eta"):  # working state stays on the server
        d["eta"] = {k: v for k, v in d["eta"].items() if not k.startswith("_")}
    d["auto_resumed"] = bool((d.get("progress") or {}).get("auto_resumed"))  # Activity Center: 「已自動繼續」
    if not d.get("error"):
        d["error"] = op_problem(d)
    return {k: (v.isoformat() if hasattr(v, "isoformat") else v) for k, v in d.items()}


ETA_SHOWN = ("none", "rough", "precise", "stalled")


def shown_eta(row: Any) -> dict[str, Any]:
    """The estimate as something outside the app reads it: "estimating" and "unknown" are no estimate yet, and an
    operation that is over has none left (MCP-TOOL-048)."""
    eta = row.eta if isinstance(row.eta, dict) else {}
    state = eta.get("state") if row.status not in ("succeeded", "failed", "cancelled") else "none"
    if state not in ETA_SHOWN or state == "none":
        return {"state": "none"}
    seconds = {k: eta[k] for k in ("p10_s", "p50_s", "p90_s") if isinstance(eta.get(k), int | float)}
    return {"state": state, **seconds}


def elapsed_ms(conn: Any, row: Any, clock: Any) -> int:
    """How long it has really been at it, pauses left out: the same clock as the app's (VID-IDX-001)."""
    spent = int(with_clock(conn, clock, [op_dict(row)])[0]["active_ms"] or 0)
    if spent:
        return spent
    # done by a version that did not keep it: what the ETA measured, or else since it started
    eta = row.eta if isinstance(row.eta, dict) else {}
    if eta.get("active_s") is not None:
        return int(eta_active_s(eta, clock.now().timestamp()) * 1000)
    if row.started_at is None or row.status not in ("succeeded", "failed", "cancelled"):
        return 0
    return max(0, int(((row.finished_at or row.updated_at or row.started_at) - row.started_at).total_seconds() * 1000))


def observe_progress(conn: Any, clock: Any, op_id: str, progress: dict[str, Any]) -> None:
    """Every progress report feeds the ETA (invariant 9). ``fraction`` wins over done/total; neither means unknown."""
    done, total = progress.get("done"), progress.get("total")
    fraction = progress.get("fraction")
    if fraction is None and total:
        fraction = min(1.0, (done or 0) / total)
    eta = conn.execute(select(operation.c.eta).where(operation.c.id == op_id)).scalar()
    unit = "bytes" if progress.get("unit") == "bytes" else "items"
    conn.execute(
        update(operation)
        .where(operation.c.id == op_id)
        .values(eta=live_eta(eta, clock.now().timestamp(), fraction, unit))
    )


def observe_job(conn: Any, clock: Any, job_id: str) -> None:
    """A labelling job has no task reporting for it: its items are the progress."""
    from .queue import counters

    n = counters(conn, job_id)
    # the photos this run analyses: those taken from the cache were done before (OP-022)
    total = n["total"] - n["cached"]
    if total <= 0:
        return
    done = total - n["pending"] - n["leased"] - n["running"]
    row = conn.execute(
        select(operation.c.progress, operation.c.status, operation.c.eta, operation.c.started_at).where(
            operation.c.id == job_id
        )
    ).first()
    if row is None:
        return
    prog = row.progress or {}
    if row.status in ("pending", "queued") and done > 0:  # its items are moving: the job is running (OP-020)
        set_op_status(conn, clock, job_id, "running", only_from=("pending", "queued"))
    started = row.started_at or conn.execute(select(operation.c.started_at).where(operation.c.id == job_id)).scalar()
    if started is not None:  # the rate counts from the start, not from the first report (ETA-029)
        from opagent_core.eta import seed_eta

        conn.execute(
            update(operation).where(operation.c.id == job_id).values(eta=seed_eta(row.eta, started.timestamp()))
        )
    now = {"done": done, "total": total, "unit": "items", "fraction": done / total}
    conn.execute(update(operation).where(operation.c.id == job_id).values(progress={**prog, **now}))
    observe_progress(conn, clock, job_id, now)


def _record_observation(conn: Any, clock: Any, op_id: str, op_type: str, eta: dict[str, Any]) -> None:
    """06 §5.8 觀測回寫, from what the operation itself recorded while it ran."""
    from opagent_db.schema import eta_calibration, perf_observation

    now = clock.now()
    actual = eta_active_s(eta, now.timestamp())
    first = eta.get("first")
    if actual <= 0 or not first:
        return
    row = conn.execute(select(operation.c.progress, operation.c.worker_id).where(operation.c.id == op_id)).first()
    prog = row.progress or {}
    # ``before``: done before this operation began, so not its work (FACE-MDL-015)
    amount = max(0.0, float(prog.get("done") or 0) - float(prog.get("before") or 0)) / actual
    is_bytes = prog.get("unit") == "bytes"
    conn.execute(
        insert(perf_observation).values(
            worker_id=row.worker_id,
            op_type=op_type,
            at=now,
            items_per_s=None if is_bytes else amount or None,
            bytes_per_s=amount or None if is_bytes else None,
        )
    )
    conn.execute(
        insert(eta_calibration).values(
            operation_id=op_id,
            op_type=op_type,
            predicted_p50=first["p50_s"],
            predicted_p10=first["p10_s"],
            predicted_p90=first["p90_s"],
            actual_s=actual,
            ratio=actual / first["p50_s"],
            covered=first["p10_s"] <= actual <= first["p90_s"],
            at=now,
        )
    )


def export_calibration(conn: Any) -> list[dict[str, Any]]:
    """The rows M0-V7 scores (spikes/m0/V7/run.py)."""
    from opagent_db.schema import eta_calibration as e

    return [
        {
            "op_type": r.op_type,
            "predicted_p10_s": r.predicted_p10,
            "predicted_p50_s": r.predicted_p50,
            "predicted_p90_s": r.predicted_p90,
            "actual_s": r.actual_s,
        }
        for r in conn.execute(select(e).where(e.c.predicted_p10.is_not(None)).order_by(e.c.id))
    ]


def plan_made(conn: Any, clock: Any, job_id: str, plan_id: str, job_kind: str) -> None:
    """A plan made at once, with no scan or analysis before it (複製到資料夾, 移到垃圾桶 from a selection): listed in
    活動 like a 依日期 plan, its job named by how it ended. Missing from 最近完成 before (audit round 129, ACT-021)."""
    for op, kind, subject in (
        (f"{plan_id}:plan", "output.plan", {"kind": "plan", "id": plan_id}),
        (job_id, "job.label", {"kind": "job", "id": job_id, "job_kind": job_kind, "uses_ai": False}),
    ):
        ensure_operation(conn, clock, op, kind, subject)
        set_op_status(conn, clock, op, "running")
        set_op_status(conn, clock, op, "succeeded")
