"""boms: the recipe orders use when an item has several

Revision ID: a3b7d91f5c28
Revises: f2a6c80d4e17
"""
from alembic import op
import sqlalchemy as sa

revision = 'a3b7d91f5c28'
down_revision = 'f2a6c80d4e17'
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column('boms', sa.Column('is_default', sa.Boolean(), server_default='false', nullable=False))


def downgrade() -> None:
    op.drop_column('boms', 'is_default')
