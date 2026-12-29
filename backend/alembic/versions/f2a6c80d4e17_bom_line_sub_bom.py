"""bom lines: the child BOM saved for this parent only

Revision ID: f2a6c80d4e17
Revises: c9e1a4d72b60
"""
from alembic import op
import sqlalchemy as sa

revision = 'f2a6c80d4e17'
down_revision = 'c9e1a4d72b60'
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column('bom_lines', sa.Column('sub_bom_id', sa.UUID(), nullable=True))
    op.create_foreign_key('fk_bom_lines_sub_bom_id', 'bom_lines', 'boms', ['sub_bom_id'], ['id'], ondelete='SET NULL')


def downgrade() -> None:
    op.drop_constraint('fk_bom_lines_sub_bom_id', 'bom_lines', type_='foreignkey')
    op.drop_column('bom_lines', 'sub_bom_id')
