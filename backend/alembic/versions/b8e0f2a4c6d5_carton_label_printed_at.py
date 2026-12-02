"""carton label_printed_at

Stamped when a packed carton's label is printed from the ERP, so the packing
screen can mark which cartons are still unlabelled.

Revision ID: b8e0f2a4c6d5
Revises: a7d9e1f3b5c4
"""
from alembic import op
import sqlalchemy as sa

revision = 'b8e0f2a4c6d5'
down_revision = 'a7d9e1f3b5c4'
branch_labels = None
depends_on = None


def upgrade():
    op.add_column('batches', sa.Column('label_printed_at', sa.DateTime(), nullable=True))


def downgrade():
    op.drop_column('batches', 'label_printed_at')
