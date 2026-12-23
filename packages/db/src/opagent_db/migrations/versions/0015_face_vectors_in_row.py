"""Keep face vectors in the row, and index the lookups by person and by photo.

Revision ID: 0015
Revises: 0014
Create Date: 2026-12-22

A 512-d vector is 2,056 bytes, just over the size PostgreSQL moves to a side table, so every comparison of a search
fetched it from there (FACE-PERF-010). The values do not change. CLUSTER writes each table again with the new storage
inside this transaction; the copy never leaves the ``bio`` schema. 200,000 faces took 3 seconds.
"""

import sqlalchemy as sa
from alembic import op

revision = "0015"
down_revision = "0014"
branch_labels = None
depends_on = None

PARTITIONS = """
SELECT format('%I.%I', n.nspname, t.relname) AS tab, format('%I', k.relname) AS pk
FROM pg_inherits i JOIN pg_class t ON t.oid = i.inhrelid JOIN pg_namespace n ON n.oid = t.relnamespace
JOIN pg_index x ON x.indrelid = t.oid AND x.indisprimary JOIN pg_class k ON k.oid = x.indexrelid
WHERE i.inhparent = to_regclass('bio.face_embedding')
"""


def upgrade() -> None:
    bind = op.get_bind()
    for table, name, column in (
        ("face", "face_person_only_idx", "person_id"),
        ("face_assignment", "fa_person_idx", "person_id"),
        ("asset_location", "asset_location_asset_idx", "asset_id"),  # read in full three times per photo ingested
    ):
        op.create_index(name, table, [column], if_not_exists=True)
    if bind.execute(sa.text("SELECT to_regclass('bio.face_embedding')")).scalar() is None:
        return
    # its partitions too; with the vector kept in, a 36-character id would be moved out instead
    op.execute(
        "ALTER TABLE bio.face_embedding ALTER COLUMN vec SET STORAGE PLAIN,"
        " ALTER COLUMN face_id SET STORAGE PLAIN, ALTER COLUMN workspace_id SET STORAGE PLAIN"
    )
    for tab, pk in bind.execute(sa.text(PARTITIONS)).all():
        op.execute(f"CLUSTER {tab} USING {pk}")
        op.execute(f"ALTER TABLE {tab} SET WITHOUT CLUSTER")
        op.execute(f"ANALYZE {tab}")


def downgrade() -> None:  # pragma: no cover - forward-only (08 §6, VERSIONING §4)
    raise NotImplementedError("migrations are forward-only; restore a backup instead")
