"""attributes: archived flag

Revision ID: a7d3c91e5b24
Revises: e5b80c2d9f17
"""
from alembic import op
import sqlalchemy as sa

revision = 'a7d3c91e5b24'
down_revision = 'e5b80c2d9f17'
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column('attributes', sa.Column('archived', sa.Boolean(), server_default=sa.false(), nullable=False))


def downgrade() -> None:
    op.drop_column('attributes', 'archived')
