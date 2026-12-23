"""A proposal target is not permission to read a folder (ADR-0077)."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "0013"
down_revision = "0012"
branch_labels = None
depends_on = None


def upgrade() -> None:
    columns = sa.inspect(op.get_bind()).get_columns("mcp_token")
    if not any(c["name"] == "output_scopes" for c in columns):
        op.add_column("mcp_token", sa.Column("output_scopes", JSONB(none_as_null=True)))


def downgrade() -> None:  # pragma: no cover - forward-only (08 §6, VERSIONING §4)
    raise NotImplementedError("migrations are forward-only; restore a backup instead")
