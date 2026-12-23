"""Keep a verifiable video snapshot in the copy journal even if the live index changes."""

import sqlalchemy as sa
from alembic import op
from opagent_db.video_snapshot_v14 import MEDIA_CHECK, snapshot_schema

revision = "0014"
down_revision = "0013"
branch_labels = None
depends_on = None


def upgrade() -> None:
    inspector = sa.inspect(op.get_bind())
    if not any(c["name"] == "file_identity" for c in inspector.get_columns("video")):
        op.add_column("video", sa.Column("file_identity", sa.Text))
    actions = {c["name"]: c for c in inspector.get_columns("output_action")}
    if "video_ref" not in actions:
        # No cascading FK. A rescan must not erase the record needed to undo a copy.
        op.add_column("output_action", sa.Column("video_ref", sa.Text))
    if not actions["asset_id"]["nullable"]:
        op.alter_column("output_action", "asset_id", existing_type=sa.Text(), nullable=True)
    if not any(c["name"] == "output_media_kind" for c in inspector.get_check_constraints("output_action")):
        op.create_check_constraint("output_media_kind", "output_action", MEDIA_CHECK)
    if not snapshot_schema(op.get_bind()):
        raise RuntimeError("incompatible video snapshot schema, roll back and inspect before upgrading")


def downgrade() -> None:  # pragma: no cover - forward-only (08 §6, VERSIONING §4)
    raise NotImplementedError("migrations are forward-only; restore a backup instead")
