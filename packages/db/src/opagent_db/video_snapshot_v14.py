"""Frozen v14 definition, shared by the historical catch-up and the video snapshot migration."""

from typing import Any
from uuid import uuid4

import sqlalchemy as sa
from sqlalchemy.engine import Connection

MEDIA_CHECK = (
    "(asset_id IS NOT NULL AND video_ref IS NULL) OR "
    "(asset_id IS NULL AND video_ref IS NOT NULL AND action = 'copy' AND "
    "COALESCE(payload->>'media_kind' = 'video' AND payload->>'video_id' = video_ref "
    "AND jsonb_typeof(payload->'size_bytes') = 'number' AND (payload->>'size_bytes')::numeric > 0, false))"
)


def _expression(bind: Connection, table: str) -> str | None:
    value: str | None = bind.scalar(
        sa.text(
            "SELECT pg_get_expr(conbin, conrelid) FROM pg_constraint "
            "WHERE conrelid=to_regclass(:table) AND conname='output_media_kind' "
            "AND contype='c' AND convalidated AND NOT connoinherit"
        ),
        {"table": table},
    )
    return value


def snapshot_schema(bind: Connection) -> bool:
    inspector = sa.inspect(bind)
    for table, names in (("output_action", ("asset_id", "video_ref")), ("video", ("file_identity",))):
        if not inspector.has_table(table):
            return False
        columns = {c["name"]: c for c in inspector.get_columns(table)}
        for name in names:
            info = columns.get(name)
            if not info or not info["nullable"] or not isinstance(info["type"], sa.Text):
                return False
    actual = _expression(bind, "output_action")
    if not actual:
        return False
    # Compare PostgreSQL's own canonical expressions. A similarly named weak or unvalidated
    # CHECK cannot justify accepting a nullable photo reference on an unstamped installation.
    temp = f"opa_media_expected_{uuid4().hex}"
    bind.exec_driver_sql(
        f"CREATE TEMP TABLE {temp} (LIKE output_action, "
        f"CONSTRAINT output_media_kind CHECK ({MEDIA_CHECK})) ON COMMIT DROP"
    )
    expected = _expression(bind, f"pg_temp.{temp}")
    bind.exec_driver_sql(f"DROP TABLE pg_temp.{temp}")
    return actual == expected


def is_snapshot_difference(diff: Any, bind: Connection) -> bool:
    if not isinstance(diff, list) or len(diff) != 1:
        return False
    change = diff[0]
    return (
        len(change) == 7
        and change[:4] == ("modify_nullable", None, "output_action", "asset_id")
        and change[5] is True
        and change[6] is False
        and isinstance(change[4].get("existing_type"), sa.Text)
        and snapshot_schema(bind)
    )
