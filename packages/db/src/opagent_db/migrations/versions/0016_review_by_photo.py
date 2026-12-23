"""Index reviews by photo.

Revision ID: 0016
Revises: 0015
Create Date: 2026-12-23

What people said about a photo is looked up for its search entry, its labels and each batch; without the index every
lookup read all reviews, so labelling a selection took time with the square of its photos (LABEL-022).
"""

from alembic import op

revision = "0016"
down_revision = "0015"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_index("review_asset_idx", "review", ["asset_id"], if_not_exists=True)


def downgrade() -> None:  # pragma: no cover - forward-only (08 §6, VERSIONING §4)
    raise NotImplementedError("migrations are forward-only; restore a backup instead")
