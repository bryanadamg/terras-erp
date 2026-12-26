"""purchase order lines: notes per item

Revision ID: e5b80c2d9f17
Revises: d1f4b7a93c52
"""
from alembic import op
import sqlalchemy as sa

revision = 'e5b80c2d9f17'
down_revision = 'd1f4b7a93c52'
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column('purchase_order_lines', sa.Column('notes', sa.Text(), nullable=True))


def downgrade() -> None:
    op.drop_column('purchase_order_lines', 'notes')
