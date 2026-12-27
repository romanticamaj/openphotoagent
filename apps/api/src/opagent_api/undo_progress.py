"""ADR-0073. A reversal can span several attempts, each with a separate Operation and exact scope."""

from __future__ import annotations

import hashlib
import json
from collections.abc import Sequence
from typing import Any

from fastapi import HTTPException
from opagent_core.ids import uuid7
from opagent_core.state_machine import JobStatus
from opagent_db.schema import audit_log, job, operation, output_action, output_plan, worker, worker_task
from sqlalchemy import bindparam, insert, select, update
from sqlalchemy.engine import Connection

from .approvals import direct_blocker
from .db import set_job_status
from .mcp_tools import plan_hash
from .output_space import plan_worker
from .state import AppState

REPAIRABLE = {
    "UNDO_SOURCE_OCCUPIED",
    "UNDO_TARGET_MODIFIED",
    "UNDO_SOURCE_CHANGED",
    "UNDO_SOURCE_UNAVAILABLE",
    "UNDO_TARGET_UNAVAILABLE",
    "UNDO_INTERRUPTED",
}
ERRORS = REPAIRABLE | {
    "UNDO_BACKUP_CHANGED",
    "UNDO_BACKUP_MISSING",
    "UNDO_TRASH_EXPIRED",
    "UNDO_JOURNAL_MISSING",
    "UNDO_RESULT_INVALID",
    "UNDO_RESTORE_FAILED",
}
# what an apply says of an action when it cannot tell that nothing was written: its journal could not be read or
# matched, or the source had changed. The worker's journal settles it when the plan is undone (OUT-EXE-029).
UNSURE = frozenset({"APPLY_INTERRUPTED", "PLAN_STALE"})
IN_PROGRESS = ("pending", "queued", "leased")


def _locked_actions(c: Connection, pid: str) -> Sequence[Any]:
    return c.execute(
        select(output_action.c.id, output_action.c.status, output_action.c.error)
        .where(output_action.c.plan_id == pid)
        .order_by(output_action.c.seq)
        .with_for_update()
    ).all()


def unsure_ids(actions: Sequence[Any]) -> list[str]:
    return [a.id for a in actions if a.status == "failed" and a.error in UNSURE]


def _state_hash(actions: Sequence[Any]) -> str:
    # The immutable plan digest deliberately excludes outcomes. Bind them too, so a newly edited
    # status cannot bring a previously finished (or skipped) action back into a retry.
    state = [(a.id, a.status, a.error) for a in actions]
    return hashlib.sha256(json.dumps(state).encode()).hexdigest()


def _task(c: Any, p: Any, j: Any) -> Any:
    # A retry has a new task. A renewed lease retains the same task id. Never take a lock here:
    # /complete already holds the task lock while it waits for the plan lock.
    return c.execute(
        select(worker_task).where(
            worker_task.c.id == (j.params or {}).get("undo_task_id"),
            worker_task.c.kind == "undo",
            worker_task.c.job_id == j.id,
            worker_task.c.payload["plan_id"].astext == p.id,
        )
    ).first()


def enqueue(
    st: AppState, c: Any, p: Any, j: Any, wid: str, *, approval_id: str | None = None, retry_by: str | None = None
) -> None:
    """Caller holds plan -> job. Never accept an action list or worker chosen by the request body."""
    active = c.scalar(
        select(worker_task.c.id)
        .where(worker_task.c.kind == "undo", worker_task.c.job_id == j.id, worker_task.c.status.in_(IN_PROGRESS))
        .limit(1)
    )
    if active:
        raise HTTPException(409, detail={"code": "UNDO_NOT_BLOCKED"})
    acts = _locked_actions(c, p.id)
    if retry_by is not None:
        state = view(c, p, j, acts)
        if not state["can_retry"]:
            raise HTTPException(409, detail={"code": state["blocker"] or "UNDO_NOT_BLOCKED"})
    wanted = "conflict" if retry_by is not None else "done"
    ids = [a.id for a in acts if a.status == wanted]
    tid = uuid7(st.clock)
    from .video_copy import task_flags

    c.execute(
        insert(worker_task).values(
            id=tid,
            kind="undo",
            job_id=j.id,
            worker_id=wid,
            payload={
                **task_flags(c, st, j, wid),
                "plan_id": p.id,
                "action_ids": ids,
                **({"unsure_ids": unsure} if (unsure := unsure_ids(acts)) else {}),
                "plan_hash": plan_hash(c, p.id),
                "state_hash": _state_hash(acts),
                "approval_id": approval_id,
                "undo_retry": retry_by is not None,
            },
        )
    )
    c.execute(update(job).where(job.c.id == j.id).values(params={**(j.params or {}), "undo_task_id": tid}))
    if retry_by is not None:
        c.execute(
            insert(audit_log).values(
                actor=retry_by,
                action="undo.retry",
                target=p.id,
                outcome="ok",
                details={"task_id": tid, "count": len(ids)},
            )
        )


def _bound(c: Any, p: Any, j: Any, t: Any) -> bool:
    from .routes_public import _current_plan

    return bool(
        t is not None
        and t.worker_id
        and j.status == "undoing"
        and p.status == "undoing"
        and _current_plan(c, p, j)
        and plan_worker(c, j) == t.worker_id
        and t.payload.get("plan_hash") == plan_hash(c, p.id)
    )


def _can_replay(c: Any, wid: str) -> bool:
    caps = c.scalar(select(worker.c.capabilities).where(worker.c.id == wid))
    return (caps or {}).get("output_replay") is True


def project_legacy(items: list[dict[str, Any]]) -> None:
    """Project historical success-with-warning without changing terminal records or allowing a replay."""
    for item in items:
        status, error = item["status"], item["error"]
        if status == "done":
            item.update(status="conflict", error="UNDO_JOURNAL_MISSING")
        elif status == "conflict" or (status == "undone" and error):
            item.update(status="conflict", error=error if error in ERRORS else "UNDO_RESULT_INVALID")


def view(c: Any, p: Any, j: Any, actions: Sequence[Any]) -> dict[str, Any]:
    t = _task(c, p, j)
    # Older versions could save 'undone' together with an error when an original sidecar backup
    # was already missing. Such a plan is not eligible to leave a terminal state or to report success.
    restored = sum(a.status == "undone" and not a.error for a in actions)
    conflicts = [a for a in actions if a.status == "conflict" or (a.status == "undone" and a.error)]
    pending = sum(a.status == "done" for a in actions)
    total = restored + len(conflicts) + pending
    blocker = None
    if p.status == "undone":
        if pending or conflicts:
            state = "blocked"
            blocker = next((a.error for a in conflicts if a.error in ERRORS), "UNDO_JOURNAL_MISSING")
            conflicts.extend(a for a in actions if a.status == "done")
        else:
            state = "complete"
    elif t is not None and t.status in IN_PROGRESS:
        state = "running"
        if t.status == "pending" and t.payload.get("undo_retry") and not _can_replay(c, t.worker_id):
            state, blocker = "blocked", "PLAN_WORKER_UNAVAILABLE"
        # the rows are settled when the Worker reports the whole run; until then its own count is what is back
        # (OUT-UNDO-026). It never says more than there is to restore.
        told = c.scalar(select(operation.c.progress).where(operation.c.id == t.id)) or {}
        if type(done := told.get("done")) is int:
            restored = max(restored, min(done, total))
    else:
        state = "blocked"
        if t is not None and (t.payload.get("approval_id") or direct_blocker(c, p, j, "undo")):
            blocker = "APPROVAL_REQUIRED"
        elif (
            not _bound(c, p, j, t)
            or t.status != "failed"
            or not conflicts
            or pending
            or (t.result or {}).get("state_hash") != _state_hash(actions)
        ):
            blocker = "PLAN_STALE"
        else:
            blocker = next(
                (
                    a.error if a.error in ERRORS else "UNDO_RESULT_INVALID"
                    for a in conflicts
                    if a.error not in REPAIRABLE
                ),
                None,
            )
            if blocker is None and not _can_replay(c, t.worker_id):
                blocker = "PLAN_WORKER_UNAVAILABLE"
    return {
        "state": state,
        "restored": restored,
        "total": total,
        "conflicts": len(conflicts),
        "can_retry": state == "blocked" and blocker is None,
        "blocker": blocker,
    }


def _normalize(ids: list[str], ok: bool, report: dict[str, Any]) -> list[dict[str, Any]]:
    # An empty journal or missing row is never affirmative evidence. Never persist raw Worker
    # exception strings or paths. A malformed identity makes the whole report ambiguous.
    rows = report.get("results")
    valid = ok and isinstance(rows, list)
    seen: dict[str, dict[str, Any]] = {}
    expected = set(ids)
    if ok and isinstance(rows, list):
        for row in rows:
            aid = row.get("action_id") if isinstance(row, dict) else None
            if not isinstance(aid, str) or aid not in expected or aid in seen:
                valid = False
                break
            seen[aid] = row

    normalized = []
    for aid in ids:
        row = seen.get(aid)
        error: str | None
        if not ok:
            error = "UNDO_RESTORE_FAILED"
        elif not valid:
            error = "UNDO_RESULT_INVALID"
        elif row is None:
            error = "UNDO_JOURNAL_MISSING"
        elif row.get("status") == "undone" and row.get("error") is None:
            error = None
        elif row.get("status") == "undone" and row.get("error") == "UNDO_BACKUP_MISSING":
            error = "UNDO_BACKUP_MISSING"
        elif row.get("status") == "conflict" and isinstance(row.get("error"), str) and row["error"] in ERRORS:
            error = row["error"]
        else:
            error = "UNDO_RESULT_INVALID"
        normalized.append({"action_id": aid, "status": "conflict" if error else "undone", "error": error})
    return normalized


def finish(c: Any, t: Any, ok: bool, report: dict[str, Any]) -> tuple[bool, dict[str, Any]]:
    """Consume an owned lease in the caller's transaction. Unbound or obsolete callbacks cannot mutate actions."""
    from .routes_public import lock_plan_job

    p, j = lock_plan_job(c, t.payload["plan_id"])
    if (
        j.id != t.job_id
        or (j.params or {}).get("undo_task_id") != t.id
        or p.status != "undoing"
        or j.status != "undoing"
    ):
        return False, {"error": "PLAN_STALE"}
    actions = _locked_actions(c, p.id)
    ids = [a.id for a in actions if a.status in ("done", "conflict")]
    if (
        not _bound(c, p, j, t)
        or t.payload.get("state_hash") != _state_hash(actions)
        or ids != t.payload.get("action_ids")
        or unsure_ids(actions) != (t.payload.get("unsure_ids") or [])
    ):
        c.execute(update(operation).where(operation.c.id == t.id).values(error={"code": "PLAN_STALE"}))
        return False, {"error": "PLAN_STALE"}

    if unsure := unsure_ids(actions):
        # those the worker found in its journal are reversed like the others; the rest never happened and stay as they
        # are. A worker that did not look proves nothing, and "undone" would leave files behind.
        listed = report.get("results")
        said = {r.get("action_id") for r in listed if isinstance(r, dict)} if isinstance(listed, list) else set()
        looked = ok and report.get("unsure_checked") is True
        ids = [a.id for a in actions if a.id in ids or (a.id in unsure and (not looked or a.id in said))]
    rows = _normalize(ids, ok, report)
    if rows:
        c.execute(
            update(output_action)
            .where(output_action.c.plan_id == p.id, output_action.c.id == bindparam("aid"))
            .values(status=bindparam("outcome"), error=bindparam("reason")),
            [{"aid": r["action_id"], "outcome": r["status"], "reason": r["error"]} for r in rows],
        )
    from .organize import mark_trashed

    mark_trashed(c, [r["action_id"] for r in rows if r["status"] == "undone"], t.worker_id, back=True)
    errors = [r["error"] for r in rows if r["error"]]
    complete = ok and not errors and (bool(ids) or report.get("results") == [])
    result = {
        "results": rows,
        "state_hash": _state_hash(_locked_actions(c, p.id)),
        "status": "undone" if complete else "failed",
    }
    if complete:
        c.execute(update(output_plan).where(output_plan.c.id == p.id).values(status="undone"))
        set_job_status(c, j.id, JobStatus.undone)
    else:
        error = errors[0] if errors else "UNDO_RESTORE_FAILED"
        c.execute(update(operation).where(operation.c.id == t.id).values(error={"code": error}))
    return complete, result
