"""work centers: the unused WARPING type is renamed KNITTING

The client runs no warping; the Routing & Ops Type list now offers KNITTING and
COVERING in its place, so any work center still typed WARPING moves with it.

Revision ID: c7e2a9d41b06
Revises: 50f83092beff
"""
from alembic import op

revision = 'c7e2a9d41b06'
down_revision = '50f83092beff'
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("UPDATE work_centers SET center_type = 'KNITTING' WHERE upper(center_type) = 'WARPING'")


def downgrade() -> None:
    op.execute("UPDATE work_centers SET center_type = 'WARPING' WHERE center_type = 'KNITTING'")
