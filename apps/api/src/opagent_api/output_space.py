"""Space estimates use indexed byte counts and Worker reports only (ADR-0070)."""

from __future__ import annotations

from typing import Any

from opagent_db.schema import asset, output_action, source, worker, worker_task
from sqlalchemy import BigInteger, func, or_, select


def plan_worker(c: Any, j: Any) -> str | None:
    """Resolve the exact dispatch target for the estimate and for the task."""
    # Estimates and other incidental RPCs are not evidence of where a source or the undo journal lives.
    params = j.params or {}
    owners = set(
        c.execute(
            select(worker_task.c.worker_id).where(
                worker_task.c.job_id == j.id, worker_task.c.kind.in_(("scan", "apply"))
            )
        ).scalars()
    )
    if params.get("source_id"):
        owners.add(c.scalar(select(source.c.worker_id).where(source.c.id == params["source_id"])))
    if "worker_id" in params:
        owners.add(params["worker_id"])
    return owners.pop() if len(owners) == 1 else None


def output_space(c: Any, plan_id: str, worker_id: str | None, *, lock: bool = False) -> list[dict[str, Any]]:
    # Both move and copy write a complete copy before any source removal. This is a conservative
    # estimate, including potential same-content skips. Do not inspect any filesystem here.
    sizes = (
        # A video action has no photo row: its verified size travels in the approved snapshot (ADR-0080).
        select(
            output_action.c.dst_alias,
            func.sum(func.coalesce(asset.c.size_bytes, output_action.c.payload["size_bytes"].astext.cast(BigInteger))),
        )
        .select_from(output_action.outerjoin(asset, output_action.c.asset_id == asset.c.id))
        .where(output_action.c.action.in_(("copy", "move")), output_action.c.dst_alias.is_not(None))
        # a video the Worker found at the destination already is skipped: it asks for no space (VID-COPY-020)
        .where(or_(output_action.c.video_ref.is_(None), output_action.c.conflict != "exists_same"))
        .group_by(output_action.c.dst_alias)
        .order_by(output_action.c.dst_alias)
    )
    requested = c.execute(sizes.where(output_action.c.plan_id == plan_id)).all()
    if not requested:
        return []

    # Hold this lock through INSERT of the new task, so a second approval sees it on READ COMMITTED.
    snapshot = select(worker.c.disk_free, worker.c.capabilities, worker.c.roots).where(worker.c.id == worker_id)
    row = c.execute(snapshot.with_for_update() if lock else snapshot).first()
    report: dict[str, Any] = {}
    volumes: dict[str, int] = {}
    if row is not None:
        report = row.disk_free if row.disk_free is not None else (row.capabilities or {}).get("disk_free") or {}
        groups = (row.capabilities or {}).get("output_volumes") or {}
        writable = {r["alias"] for r in row.roots if r.get("mode") == "rw"}
        if isinstance(groups, dict):
            volumes = {k: v for k, v in groups.items() if k in writable and type(v) is int and v > 0}
    pending = select(worker_task.c.payload["plan_id"].astext).where(
        worker_task.c.kind == "apply",
        worker_task.c.worker_id == worker_id,
        worker_task.c.status.in_(("pending", "queued", "leased")),
    )
    reservations = dict(
        c.execute(sizes.where(output_action.c.plan_id.in_(pending), output_action.c.plan_id != plan_id)).all()
    )
    rows = []
    wanted = {root: int(size or 0) for root, size in requested}
    for root, size in requested:
        required = int(size or 0)
        peers = {k for k, v in volumes.items() if v == volumes.get(root)} or {root}
        total = sum(wanted.get(k, 0) for k in peers)
        queued = sum(int(reservations.get(k) or 0) for k in peers)
        samples = [report.get(f"output:{k}") for k in peers] if isinstance(report, dict) else []
        free = min((n for n in samples if type(n) is int and n >= 0), default=None)
        rows.append(
            {
                "root": root,
                "required_bytes": required,
                **({"shared_required_bytes": total} if len(peers) > 1 else {}),
                "queued_bytes": queued,
                "free_bytes": free,
                "insufficient": free is not None and total + queued > free,
            }
        )
    return rows


def space_params(row: dict[str, Any]) -> dict[str, int]:
    required = row.get("shared_required_bytes", row["required_bytes"])
    return {"req": required + row["queued_bytes"], "free": row["free_bytes"]}
