"""Local video catalogue and sampled frames, separate from the photo pipeline (ADR-0059)."""

import sqlalchemy as sa
from alembic import op
from opagent_db.schema import Vector
from sqlalchemy.dialects.postgresql import ARRAY

revision = "0012"
down_revision = "0011"
branch_labels = None
depends_on = None


def upgrade() -> None:
    tables = sa.inspect(op.get_bind()).get_table_names()
    if "video" not in tables:
        op.create_table(
            "video",
            sa.Column("id", sa.Text, primary_key=True),
            sa.Column("source_id", sa.Text, sa.ForeignKey("source.id", ondelete="CASCADE"), nullable=False),
            sa.Column("rel_path", sa.Text, nullable=False),
            sa.Column("name", sa.Text, nullable=False),
            sa.Column("size_bytes", sa.BigInteger, nullable=False),
            sa.Column("modified_at", sa.Text, nullable=False),
            sa.Column("created_at", sa.Text),
            sa.Column("created_source", sa.Text),
            sa.Column("duration_ms", sa.Integer),
            sa.Column("frames_ms", ARRAY(sa.Integer), nullable=False),
            sa.Column("sample_target", sa.Integer, nullable=False, server_default="0"),
            sa.Column("preview_issue", sa.Text),
            sa.Column("visual_issue", sa.Text),
            sa.Column("fingerprint", sa.Text),
            sa.Column("generation", sa.Text, nullable=False),
            sa.UniqueConstraint("source_id", "rel_path"),
        )
    if "video_frame" not in tables:
        op.create_table(
            "video_frame",
            sa.Column("video_id", sa.Text, sa.ForeignKey("video.id", ondelete="CASCADE"), primary_key=True),
            sa.Column("at_ms", sa.Integer, primary_key=True),
            sa.Column("content_hash", sa.Text, nullable=False),
            sa.Column("vec", Vector()),
        )


def downgrade() -> None:  # pragma: no cover - forward-only (08 §6, VERSIONING §4)
    raise NotImplementedError("migrations are forward-only; restore a backup instead")
