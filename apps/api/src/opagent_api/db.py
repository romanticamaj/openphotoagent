"""DB helpers for the API (sync SQLAlchemy Core)."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta, timezone
from typing import Any

from opagent_core.state_machine import JobStatus, transition
from opagent_db.schema import event, job, workspace
from sqlalchemy import ARRAY, Text, any_, case, cast, func, insert, literal, select, update
from sqlalchemy.dialects.postgresql import JSONB, array
from sqlalchemy.engine import Connection


def write_setting(conn: Connection, ws: str, key: str, value: Any, *, merge: bool = False) -> None:
    """ADR-0075. Update a single key against the row PostgreSQL actually locks, never an older Python copy.

    Merge only explicitly submitted fields of an object. A scalar or a full replacement (including a
    privacy purge) must not retain old fields. Both SQL NULL and JSON null count as an empty object.
    """

    def obj(column: Any) -> Any:
        return case((func.jsonb_typeof(column) == "object", column), else_=literal({}, type_=JSONB))

    settings = workspace.c.settings
    changes = literal(value, type_=JSONB)
    branch = obj(settings[key]).op("||")(changes) if merge else changes
    conn.execute(
        update(workspace)
        .where(workspace.c.id == ws)
        .values(settings=func.jsonb_set(obj(settings), array([key], type_=Text), branch))
    )


def set_job_status(conn: Connection, job_id: str, target: JobStatus, clock: Any = None, **extra: Any) -> None:
    cur = conn.execute(select(job.c.status).where(job.c.id == job_id).with_for_update()).scalar_one()
    ev = transition(JobStatus(cur), target)
    conn.execute(update(job).where(job.c.id == job_id).values(status=target.value, **extra))
    conn.execute(insert(event).values(kind=ev.kind, payload={"job_id": job_id, "from": cur, "to": target.value}))
    if clock is not None:
        from .operations import project_job

        project_job(conn, clock, job_id, target.value)


def to_aware(ts: datetime | None, offset_min: int | None) -> datetime | None:
    if ts is None:
        return None
    if ts.tzinfo is None:
        ts = ts.replace(tzinfo=UTC)
    return ts.astimezone(timezone(timedelta(minutes=offset_min or 0)))


def offset_minutes(dt: datetime) -> int:
    off = dt.utcoffset()
    return int(off.total_seconds() // 60) if off is not None else 0


def among(col: Any, values: Any) -> Any:
    """``col IN values`` as one parameter. One per value stops at 65,535: a plan with more files could not report that
    it was done (OUT-EXE-041)."""
    return col == any_(cast(list(values), ARRAY(Text)))
